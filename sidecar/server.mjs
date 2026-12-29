import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BRIDGE_VERSION = '3.4.0';
const CONFIG_PATH = path.join(__dirname, 'config.json');
const HISTORY_PATH = path.join(__dirname, 'history.json');
const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const MCP_CONFIG_PATH = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');

function loadConfig() {
  const defaults = {
    port: 47391,
    token: '',
    workspaceDir: path.resolve(__dirname, '..', '..'),
    inboxDir: path.resolve(__dirname, '..', 'inbox'),
    outputDir: path.resolve(__dirname, '..', '..', 'research_and_qa'),
  };
  let fileCfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      console.error('[ask-antigravity] Failed to parse config.json:', err.message);
    }
  }
  const merged = {
    ...defaults,
    ...fileCfg,
    port: Number(process.env.ASK_ANTIGRAVITY_PORT || fileCfg.port || defaults.port),
    token: process.env.ASK_ANTIGRAVITY_TOKEN || fileCfg.token || '',
  };
  if (!merged.token) {
    merged.token = crypto.randomBytes(24).toString('hex');
    try {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
    } catch {
      // ignore
    }
  }
  return merged;
}

const config = loadConfig();
fs.mkdirSync(config.inboxDir, { recursive: true });
fs.mkdirSync(config.outputDir, { recursive: true });

const MAX_BODY_BYTES = 25 * 1024 * 1024;

// Multi-profile reverse command router: Antigravity -> Chrome extension (background.js)
// Tracks each connected Chrome profile by clientId so Work & Personal profiles never collide.
const chromeClients = new Map(); // clientId -> { clientId, profile, lastSeenAt, lastFocusedAt, queue: [], waiter: null }
const inflightChromeResults = new Map(); // cmdId -> { resolve, timer, clientId }

function getOrCreateClient(clientId, profile) {
  const id = String(clientId || 'default').slice(0, 64);
  let client = chromeClients.get(id);
  if (!client) {
    client = {
      clientId: id,
      profile: String(profile || 'Default').slice(0, 40),
      lastSeenAt: Date.now(),
      lastFocusedAt: Date.now(),
      queue: [],
      waiter: null,
    };
    chromeClients.set(id, client);
  } else {
    client.lastSeenAt = Date.now();
    if (profile) client.profile = String(profile).slice(0, 40);
  }
  return client;
}

function listActiveClients() {
  const now = Date.now();
  const active = [];
  for (const [id, c] of chromeClients.entries()) {
    if (now - c.lastSeenAt > 120000 && !c.waiter) {
      chromeClients.delete(id);
      continue;
    }
    active.push({
      clientId: c.clientId,
      profile: c.profile,
      connected: Boolean(c.waiter) || now - c.lastSeenAt < 35000,
      lastFocusedAt: c.lastFocusedAt,
      lastSeenAt: c.lastSeenAt,
    });
  }
  active.sort((a, b) => b.lastFocusedAt - a.lastFocusedAt);
  return active;
}

function selectTargetClient(requestedProfile, requestedClientId) {
  const now = Date.now();
  const candidates = Array.from(chromeClients.values()).filter(
    (c) => Boolean(c.waiter) || now - c.lastSeenAt < 45000
  );
  if (!candidates.length) return null;

  if (requestedClientId) {
    const exactId = candidates.find((c) => c.clientId === requestedClientId);
    if (exactId) return exactId;
  }
  if (requestedProfile) {
    const needle = String(requestedProfile).toLowerCase();
    const exactProf = candidates.find((c) => c.profile.toLowerCase() === needle);
    if (exactProf) return exactProf;
    const partialProf = candidates.find((c) => c.profile.toLowerCase().includes(needle));
    if (partialProf) return partialProf;
  }
  // Prefer most recently focused Chrome profile with an active poller
  candidates.sort((a, b) => {
    const aWait = a.waiter ? 1 : 0;
    const bWait = b.waiter ? 1 : 0;
    if (aWait !== bWait) return bWait - aWait;
    return b.lastFocusedAt - a.lastFocusedAt;
  });
  return candidates[0];
}

function enqueueChromeCommand(cmdObj, timeoutMs = 12000) {
  const target = selectTargetClient(cmdObj.profile, cmdObj.clientId);
  if (!target) {
    return Promise.resolve({
      ok: false,
      error: cmdObj.profile
        ? `No active Chrome profile matching "${cmdObj.profile}" found. Connected profiles: ${listActiveClients().map((c) => c.profile).join(', ') || 'none'}`
        : 'No Ask Antigravity Chrome extension worker is connected (open Chrome with the extension enabled).',
    });
  }

  const id = crypto.randomUUID();
  const cmd = { id, ...cmdObj, createdAt: Date.now() };
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      inflightChromeResults.delete(id);
      const idx = target.queue.findIndex((c) => c.id === id);
      if (idx !== -1) target.queue.splice(idx, 1);
      resolve({ ok: false, error: `Timed out waiting for Chrome profile "${target.profile}"` });
    }, timeoutMs);

    inflightChromeResults.set(id, { resolve, timer, clientId: target.clientId });

    if (target.waiter) {
      const waiter = target.waiter;
      target.waiter = null;
      clearTimeout(waiter.timer);
      waiter.deliver([cmd]);
    } else {
      target.queue.push(cmd);
    }
  });
}

function waitForChromeCommands(clientId, profile, timeoutMs = 20000) {
  const client = getOrCreateClient(clientId, profile);
  if (client.queue.length > 0) {
    const batch = client.queue.splice(0, client.queue.length);
    return Promise.resolve(batch);
  }
  // Replace any stale previous waiter for this client
  if (client.waiter) {
    clearTimeout(client.waiter.timer);
    client.waiter.deliver([]);
    client.waiter = null;
  }
  return new Promise((resolve) => {
    const entry = {
      deliver: (cmds) => resolve(cmds),
      timer: null,
    };
    entry.timer = setTimeout(() => {
      if (client.waiter === entry) client.waiter = null;
      resolve([]);
    }, Math.min(Math.max(timeoutMs, 1000), 25000));
    client.waiter = entry;
  });
}

function isChromeDevtoolsMcpConfigured() {
  try {
    if (!fs.existsSync(MCP_CONFIG_PATH)) return false;
    const parsed = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf8'));
    const srv = parsed?.mcpServers?.['chrome-devtools'];
    return Boolean(srv && srv.disabled !== true);
  } catch {
    return false;
  }
}

function readHistory() {
  if (!fs.existsSync(HISTORY_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendHistory(entry) {
  const list = readHistory();
  const filtered = entry.conversationId
    ? list.filter((x) => x.conversationId !== entry.conversationId)
    : list;
  filtered.unshift(entry);
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(filtered.slice(0, 50), null, 2), 'utf8');
}

function slugify(str, maxLen = 36) {
  return (
    String(str || 'session')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen) || 'session'
  );
}

function sanitizeCliArg(str, maxLen = 300) {
  return String(str || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["'`^&|<>%!$]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isSafeConversationId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id);
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return origin.startsWith('chrome-extension://');
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && origin.startsWith('chrome-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Ask-Antigravity-Token, X-Chrome-Client-Id, X-Chrome-Profile');
}

function sendJson(req, res, statusCode, data) {
  setCorsHeaders(req, res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large (max 25MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body: ' + err.message));
      }
    });
    req.on('error', reject);
  });
}

function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const spawnCmd = isWin ? 'cmd.exe' : cmd;
    const spawnArgs = isWin ? ['/d', '/c', cmd, ...args] : args;
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: config.workspaceDir,
      shell: false,
      windowsHide: true,
      env: process.env,
      ...opts,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => (stdout += d.toString()));
    child.stderr?.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) => {
      resolve({ code: -1, stdout, stderr: stderr + '\n' + err.message });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 0, stdout, stderr });
    });
  });
}

let cachedUserName = null;
async function detectUserName() {
  if (cachedUserName !== null) return cachedUserName;
  if (config.displayName && String(config.displayName).trim()) {
    cachedUserName = String(config.displayName).trim();
    return cachedUserName;
  }
  // 1. Try git global user.name (works automatically for most developers)
  try {
    const gitRes = await runCommand('git', ['config', '--global', 'user.name']);
    const gitName = (gitRes.stdout || '').trim();
    if (gitRes.code === 0 && gitName) {
      cachedUserName = gitName.split(/\s+/)[0];
      return cachedUserName;
    }
  } catch {
    // ignore
  }
  // 2. Fallback to OS username only if it looks like a human first name
  try {
    const rawUser = os.userInfo().username || '';
    const generic = /^(admin|administrator|user|root|ubuntu|dev|guest|owner|default|pc|desktop|laptop|mac|workstation)$/i;
    const looksHuman = /^[A-Za-z]{2,18}$/.test(rawUser) && rawUser !== rawUser.toUpperCase() && !generic.test(rawUser);
    if (looksHuman) {
      cachedUserName = rawUser.charAt(0).toUpperCase() + rawUser.slice(1);
      return cachedUserName;
    }
  } catch {
    // ignore
  }
  cachedUserName = '';
  return cachedUserName;
}

let cachedAgentApiAvailable = null;
async function checkAgentApi() {
  if (cachedAgentApiAvailable !== null) return cachedAgentApiAvailable;
  const res = await runCommand('agentapi', ['--help']);
  cachedAgentApiAvailable = res.code === 0 && res.stdout.includes('new-conversation');
  return cachedAgentApiAvailable;
}

function hasConversationService() {
  return Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
}

async function callConversationService(method, bodyObj) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) {
    throw new Error('ConversationService env vars not set');
  }
  const resp = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(bodyObj || {}),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`ConversationService/${method} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : {};
}

function parseConversationIdFromOutput(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try {
    const obj = JSON.parse(trimmed);
    return obj.conversationId || obj.conversation_id || obj.id || obj.conversation?.id || null;
  } catch {
    const uuidMatch = trimmed.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (uuidMatch) return uuidMatch[0];
    const idLine = trimmed.match(/(?:conversation[_\s-]*id|id)\s*[:=]\s*([a-zA-Z0-9_-]+)/i);
    if (idLine) return idLine[1];
  }
  return null;
}

function unquoteArg(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function tryParseJson(val) {
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
}

function formatToolAction(tc) {
  if (!tc || !tc.name) return null;
  const name = tc.name;
  const args = tc.args || {};

  if (name === 'update_focus') {
    const focus = unquoteArg(args.focus);
    return { kind: 'focus', label: String(focus || '').trim() };
  }
  if (name === 'update_steps') {
    const parsed = tryParseJson(args.steps);
    if (Array.isArray(parsed)) {
      return { kind: 'steps', steps: parsed.map((s) => ({ title: String(s.title || ''), status: String(s.status || 'pending') })) };
    }
    return null;
  }
  if (name === 'call_mcp_tool') {
    const srv = unquoteArg(args.ServerName) || 'mcp';
    const tool = unquoteArg(args.ToolName) || 'tool';
    const prettySrv = srv === 'chrome-devtools' ? 'Chrome' : srv;
    const prettyTool = String(tool).replace(/_/g, ' ');
    return { kind: 'tool', label: `${prettySrv} · ${prettyTool}` };
  }
  if (name === 'run_command') {
    const summary = unquoteArg(args.toolSummary);
    return { kind: 'tool', label: summary ? `Run · ${summary}` : 'Running command' };
  }
  if (name === 'read_file') {
    const p = String(unquoteArg(args.Path) || '');
    const base = p.split(/[\\/]/).pop() || 'file';
    return { kind: 'tool', label: `Reading ${base}` };
  }
  if (name === 'write_file') {
    const p = String(unquoteArg(args.Path) || '');
    const base = p.split(/[\\/]/).pop() || 'file';
    return { kind: 'tool', label: `Writing ${base}` };
  }
  if (name === 'edit_file') {
    const p = String(unquoteArg(args.Path) || '');
    const base = p.split(/[\\/]/).pop() || 'file';
    return { kind: 'tool', label: `Editing ${base}` };
  }
  if (name === 'search_web') {
    const q = String(unquoteArg(args.query) || '').slice(0, 50);
    return { kind: 'tool', label: q ? `Web search · ${q}` : 'Searching web' };
  }
  if (name === 'invoke_subagent') {
    const role = unquoteArg(args.Role) || unquoteArg(args.TypeName) || 'subagent';
    return { kind: 'tool', label: `Agent · ${role}` };
  }
  return { kind: 'tool', label: name.replace(/_/g, ' ') };
}

function summarizeThinking(thinkingRaw) {
  const clean = String(thinkingRaw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  // Take up to 2 concise sentences (~220 chars)
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = sentences[0] || clean;
  if (sentences.length > 1 && out.length < 110) {
    out += ' ' + sentences[1];
  }
  return out.length > 230 ? out.slice(0, 227) + '…' : out;
}

function cleanUserInputContent(raw) {
  const str = String(raw || '');
  const match = str.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const body = (match ? match[1] : str).trim().replace(/^"+|"+$/g, '').trim();

  if (body.startsWith('[Ask Antigravity Chrome Handoff]') || body.startsWith('[Ask Antigravity]')) {
    let originalPrompt = '';
    let tabTitle = '';
    let tabUrl = '';
    let controls = '';

    // 1. Prefer exact verbatim original prompt saved in meta.json next to brief.md
    const briefMatch = body.match(/([A-Za-z]:\\[^\r\n"]+?\\ask-antigravity\\inbox\\[^\\\r\n"]+\\brief\.md)/i);
    if (briefMatch) {
      try {
        const metaPath = path.join(path.dirname(briefMatch[1]), 'meta.json');
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          if (typeof meta.prompt === 'string' && meta.prompt.trim()) {
            originalPrompt = meta.prompt.trim();
          }
          if (meta.tab?.title) tabTitle = String(meta.tab.title);
          if (meta.tab?.url) tabUrl = String(meta.tab.url);
        }
      } catch {
        // fall back to regex parsing below
      }
    }

    // 2. Fallback regex extraction from prompt wrapper
    if (!originalPrompt) {
      const reqMatch = body.match(/(?:User request|Request):\s*([\s\S]*?)(?:\nUse the ask-antigravity skill|\.\s*Follow ask-antigravity skill|$)/i);
      originalPrompt = (reqMatch ? reqMatch[1] : body).trim();
    }
    if (!tabTitle) {
      const tabMatch = body.match(/Target Chrome tab:\s*"([^"]+)"\s*\(([^)]+)\)/i);
      if (tabMatch) {
        tabTitle = tabMatch[1];
        tabUrl = tabMatch[2];
      } else {
        const urlMatch = body.match(/for Chrome tab\s+(https?:\/\/[^\s.]+[^\s]*)/i);
        if (urlMatch) tabUrl = urlMatch[1].replace(/\.$/, '');
      }
    }
    const ctrlMatch = body.match(/(?:Enabled controls|Controls):\s*([^\n.]+)/i);
    if (ctrlMatch) controls = ctrlMatch[1].trim();

    return {
      text: originalPrompt,
      tabTitle,
      tabUrl,
      controls,
      fromChrome: true,
    };
  }

  return { text: body, fromChrome: false };
}

function readTranscriptMessages(conversationId) {
  if (!isSafeConversationId(conversationId)) {
    return { messages: [], liveProgress: null, found: false };
  }
  const logDir = path.join(BRAIN_DIR, conversationId, '.system_generated', 'logs');
  const fullPath = path.join(logDir, 'transcript_full.jsonl');
  const compactPath = path.join(logDir, 'transcript.jsonl');
  const targetPath = fs.existsSync(fullPath) ? fullPath : fs.existsSync(compactPath) ? compactPath : null;

  if (!targetPath) {
    return { messages: [], liveProgress: null, found: false };
  }

  const raw = fs.readFileSync(targetPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const messages = [];

  let turnSteps = 0;
  let turnTimeline = [];
  let turnFocus = '';
  let turnChecklist = [];
  let turnThinking = '';
  let turnStartedAt = '';
  let lastActivityAt = '';

  const resetTurnProgress = (ts) => {
    turnSteps = 0;
    turnTimeline = [];
    turnFocus = '';
    turnChecklist = [];
    turnThinking = '';
    turnStartedAt = ts || '';
  };

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry.created_at) lastActivityAt = entry.created_at;

    if (entry.type === 'USER_INPUT' && entry.content) {
      const cleaned = cleanUserInputContent(entry.content);
      if (cleaned.text) {
        messages.push({
          id: `u-${entry.step_index}`,
          role: 'user',
          text: cleaned.text,
          tabTitle: cleaned.tabTitle || '',
          tabUrl: cleaned.tabUrl || '',
          controls: cleaned.controls || '',
          fromChrome: cleaned.fromChrome,
          createdAt: entry.created_at || '',
        });
        resetTurnProgress(entry.created_at);
      }
    } else if (entry.type === 'PLANNER_RESPONSE') {
      turnSteps++;
      if (entry.thinking) {
        const summary = summarizeThinking(entry.thinking);
        if (summary) turnThinking = summary;
      }
      if (Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0) {
        for (const tc of entry.tool_calls) {
          const parsed = formatToolAction(tc);
          if (!parsed) continue;
          if (parsed.kind === 'focus' && parsed.label) {
            turnFocus = parsed.label;
          } else if (parsed.kind === 'steps' && parsed.steps) {
            turnChecklist = parsed.steps;
          } else if (parsed.kind === 'tool' && parsed.label) {
            turnTimeline.push({
              label: parsed.label,
              at: entry.created_at || '',
            });
          }
        }
      }
      if (entry.content && String(entry.content).trim()) {
        messages.push({
          id: `a-${entry.step_index}`,
          role: 'assistant',
          text: String(entry.content).trim(),
          model: entry.model || '',
          toolCount: turnTimeline.length,
          thinkingSummary: turnThinking,
          recentTools: turnTimeline.slice(-8).map((t) => t.label),
          createdAt: entry.created_at || '',
        });
        resetTurnProgress(entry.created_at);
      }
    } else if (entry.type === 'GENERIC') {
      // Tool completion heartbeat
      if (entry.created_at) lastActivityAt = entry.created_at;
    }
  }

  return {
    messages: messages.slice(-60),
    liveProgress: {
      focus: turnFocus,
      thinking: turnThinking,
      checklist: turnChecklist,
      timeline: turnTimeline.slice(-8),
      totalToolCalls: turnTimeline.length,
      stepCount: turnSteps,
      turnStartedAt,
      lastActivityAt,
    },
    found: true,
  };
}

function buildBriefMarkdown(payload, files) {
  const tab = payload.tab || {};
  const controls = payload.controls || {};
  const enabledControls = Object.entries(controls)
    .filter(([, v]) => Boolean(v))
    .map(([k]) => k);

  const lines = [
    '# Ask Antigravity — Chrome Handoff Brief',
    '',
    `- **Received At:** ${new Date().toISOString()}`,
    `- **Session Mode:** ${payload.targetMode === 'continue' ? `Continue (${payload.conversationId})` : 'New Chat'}`,
    `- **Requested Model:** ${payload.model || 'pro'}`,
    `- **Active Chrome Tab Title:** ${tab.title || '(none)'}`,
    `- **Active Chrome Tab URL:** ${tab.url || '(none)'}`,
    `- **Active Command Controls:** ${enabledControls.length ? enabledControls.join(', ') : 'general'}`,
  ];

  if (payload.outputHint) lines.push(`- **Preferred Output Filename / Tag:** \`${payload.outputHint}\``);
  if (files.pageTextPath) lines.push(`- **Captured Page Text File:** \`${files.pageTextPath}\``);
  if (files.screenshotPath) lines.push(`- **Captured Screenshot File:** \`${files.screenshotPath}\``);
  if (files.tabsPath) {
    const count = Array.isArray(payload.allTabs) ? payload.allTabs.length : 0;
    const grp = payload.selectedGroupTitle ? ` (Group: ${payload.selectedGroupTitle})` : '';
    lines.push(`- **Selected Chrome Tabs File (${count} tab${count === 1 ? '' : 's'}${grp}):** \`${files.tabsPath}\``);
  }

  lines.push('', '## User Prompt', '', payload.prompt || '(No prompt provided — execute the enabled command controls on the target tab.)', '');

  if (payload.selection) {
    lines.push('## Highlighted Selection from Page', '', '```text', payload.selection, '```', '');
  }

  lines.push('## Execution Instructions for Antigravity', '');
  if (controls.debugDump) {
    lines.push('- **Debug & Dump Data:** Attach to the target Chrome tab via `chrome-devtools` MCP (`list_pages` -> match URL). Use `evaluate_script(..., filePath=...)`, `take_snapshot(..., filePath=...)`, or `get_network_request(..., responseFilePath=...)` to dump large datasets directly to files inside `research_and_qa/` instead of printing raw dumps into chat.');
  }
  if (controls.summarizeToFile) {
    lines.push('- **Summarize to File:** Generate a clean, structured Markdown summary (and CSV/JSON if tabular/list data) inside `research_and_qa/` and link the saved files in your reply.');
  }
  if (controls.twoWayExplore) {
    lines.push('- **Two-Way Explore:** You are authorized to scroll, expand sections, navigate, or inspect subpages inside the live Chrome tab via `chrome-devtools` MCP to collect complete data (pause before any destructive/submit/payment action).');
  }
  if (controls.runAutomation) {
    lines.push('- **Apply to Automation Workflow:** Write a reusable script in `scripts/` (or connect to requested workspace/Google Docs/Sheets workflows) so this extraction & summary can be re-run cleanly.');
  }
  if (controls.readOnlyQa) {
    lines.push('- **Read-Only Q&A:** Answer strictly from the captured context and read-only inspection without clicking or modifying the page.');
  }
  if (!enabledControls.length) {
    lines.push('- Match the target Chrome tab via `chrome-devtools` MCP if live inspection helps, otherwise answer directly from the captured context.');
  }
  lines.push('');
  return lines.join('\n');
}

async function dispatchToAntigravity({ targetMode, conversationId, model, title, briefPath, payload }) {
  const tab = payload.tab || {};
  const controls = Object.entries(payload.controls || {})
    .filter(([, v]) => Boolean(v))
    .map(([k]) => k);

  const hasTab = Boolean(tab.url);
  const fullPrompt = [
    `[Ask Antigravity Chrome Handoff]`,
    `Read the full handoff brief at "${briefPath}".`,
    hasTab ? `Target Chrome tab: "${tab.title || 'Untitled'}" (${tab.url}).` : '',
    `Enabled controls: ${controls.length ? controls.join(', ') : 'default'}.`,
    payload.outputHint ? `Output hint: ${payload.outputHint}.` : '',
    `User request: ${payload.prompt || 'Execute the enabled controls on this Chrome tab.'}`,
    `Use the ask-antigravity skill and chrome-devtools MCP (--autoConnect) when live tab inspection, large-data file dumping, or two-way exploration is enabled.`,
  ]
    .filter(Boolean)
    .join('\n');

  const safeCliPrompt = sanitizeCliArg(
    `[Ask Antigravity] Read brief file at ${briefPath}${hasTab ? ` for Chrome tab ${tab.url}` : ''}. Controls: ${controls.join(',') || 'default'}. Request: ${payload.prompt || 'Execute controls'}. Follow ask-antigravity skill.`,
    900
  );

  const safeTitle = sanitizeCliArg(title || (tab.title ? `Chrome: ${tab.title}` : 'Chrome Session'), 100);
  const validModels = new Set(['flash_lite', 'flash', 'pro']);
  const chosenModel = validModels.has(model) ? model : 'pro';

  if (targetMode === 'continue' && conversationId) {
    const args = ['send-message', '--as-user', `--model=${chosenModel}`, conversationId, safeCliPrompt];
    const res = await runCommand('agentapi', args);
    if (res.code !== 0) {
      throw new Error(`agentapi send-message failed (code ${res.code}): ${res.stderr || res.stdout}`);
    }
    return {
      backend: 'agentapi:send-message',
      conversationId,
      title: safeTitle,
      runState: 'RUN_STATE_RUNNING',
      rawOutput: res.stdout.trim(),
    };
  }

  if (hasConversationService()) {
    try {
      const body = {
        title: title || (tab.title ? `Chrome: ${tab.title}` : 'Chrome Session'),
        model: chosenModel,
        tags: ['ask-antigravity'],
        prompt: [{ text: fullPrompt }],
      };
      if (process.env.ANTIGRAVITY_PROJECT_ID) {
        body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
      }
      const resp = await callConversationService('CreateConversation', body);
      const conv = resp.conversation || {};
      return {
        backend: 'ConversationService:CreateConversation',
        conversationId: conv.id || null,
        title: conv.annotations?.title || body.title,
        runState: conv.state?.runState || 'RUN_STATE_RUNNING',
      };
    } catch (err) {
      console.warn('[ask-antigravity] ConversationService fallback to agentapi:', err.message);
    }
  }

  const args = [
    'new-conversation',
    `--model=${chosenModel}`,
    `--title=${safeTitle}`,
    safeCliPrompt,
  ];
  const res = await runCommand('agentapi', args);
  if (res.code !== 0) {
    throw new Error(`agentapi new-conversation failed (code ${res.code}): ${res.stderr || res.stdout}`);
  }
  const createdId = parseConversationIdFromOutput(res.stdout);
  return {
    backend: 'agentapi:new-conversation',
    conversationId: createdId,
    title: safeTitle,
    runState: 'RUN_STATE_RUNNING',
    rawOutput: res.stdout.trim(),
  };
}

async function handleRequest(req, res) {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) {
    return sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://127.0.0.1:${config.port}`);
  const pathname = parsedUrl.pathname;
  const reqToken = req.headers['x-ask-antigravity-token'] || '';
  const authenticated = reqToken === config.token;

  if (req.method === 'GET' && pathname === '/health') {
    const [agentapiReady, userName] = await Promise.all([checkAgentApi(), detectUserName()]);
    const profiles = listActiveClients();
    return sendJson(req, res, 200, {
      ok: true,
      service: 'ask-antigravity-bridge',
      version: BRIDGE_VERSION,
      port: config.port,
      authenticated,
      userName,
      agentapiReady,
      conversationServiceReady: hasConversationService(),
      transcriptSyncReady: fs.existsSync(BRAIN_DIR),
      chromeDevtoolsConfigured: isChromeDevtoolsMcpConfigured(),
      chromeWorkerConnected: profiles.some((p) => p.connected),
      connectedProfiles: profiles.map((p) => ({ clientId: p.clientId, profile: p.profile, connected: p.connected })),
      workspaceDir: config.workspaceDir,
    });
  }

  if (!authenticated) {
    return sendJson(req, res, 401, { ok: false, error: 'Invalid or missing bridge token' });
  }

  // Multi-profile: list active Chrome profiles
  if (req.method === 'GET' && pathname === '/chrome/profiles') {
    return sendJson(req, res, 200, { ok: true, profiles: listActiveClients() });
  }

  // Multi-profile: record which Chrome profile was most recently focused
  if (req.method === 'POST' && pathname === '/chrome/focus') {
    const clientId = req.headers['x-chrome-client-id'] || 'default';
    const profile = req.headers['x-chrome-profile'] || 'Default';
    const client = getOrCreateClient(clientId, profile);
    client.lastFocusedAt = Date.now();
    return sendJson(req, res, 200, { ok: true, clientId: client.clientId, profile: client.profile });
  }

  // Reverse control: Chrome extension background.js long-polls for commands from Antigravity
  if (req.method === 'GET' && pathname === '/chrome/next') {
    const timeout = Number(parsedUrl.searchParams.get('timeout') || 20000);
    const clientId = req.headers['x-chrome-client-id'] || parsedUrl.searchParams.get('clientId') || 'default';
    const profile = req.headers['x-chrome-profile'] || parsedUrl.searchParams.get('profile') || 'Default';
    const commands = await waitForChromeCommands(clientId, profile, timeout);
    return sendJson(req, res, 200, { ok: true, commands });
  }

  // Reverse control: Chrome extension posts execution result back
  const resMatch = pathname.match(/^\/chrome\/result\/([^/]+)$/);
  if (req.method === 'POST' && resMatch) {
    const cmdId = decodeURIComponent(resMatch[1]);
    const clientId = req.headers['x-chrome-client-id'] || 'default';
    const profile = req.headers['x-chrome-profile'] || 'Default';
    getOrCreateClient(clientId, profile);
    let resultBody = {};
    try {
      resultBody = await readJsonBody(req);
    } catch {
      resultBody = { ok: false, error: 'Invalid result JSON' };
    }
    const waiter = inflightChromeResults.get(cmdId);
    if (waiter) {
      clearTimeout(waiter.timer);
      inflightChromeResults.delete(cmdId);
      waiter.resolve({ ...resultBody, profile });
    }
    return sendJson(req, res, 200, { ok: true });
  }

  // Reverse control: Antigravity sends a browser/tab-group command to Chrome extension
  if (req.method === 'POST' && pathname === '/chrome/command') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
    if (!body.action) {
      return sendJson(req, res, 400, { ok: false, error: 'Missing action field' });
    }
    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs || 12000), 2000), 30000);
    const result = await enqueueChromeCommand(body, timeoutMs);
    return sendJson(req, res, result.ok ? 200 : 504, result);
  }

  // Graceful self-restart for sidecar restart_policy: always
  if (req.method === 'POST' && pathname === '/admin/reload') {
    sendJson(req, res, 200, { ok: true, reloading: true, version: BRIDGE_VERSION });
    setTimeout(() => process.exit(0), 150);
    return;
  }

  if (req.method === 'GET' && pathname === '/conversations') {
    const localHistory = readHistory();
    let liveConversations = [];
    if (hasConversationService()) {
      try {
        const body = { pageSize: 25, includeArchived: false };
        if (process.env.ANTIGRAVITY_PROJECT_ID) {
          body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
        }
        const resp = await callConversationService('ListConversations', body);
        liveConversations = (resp.conversations || []).map((c) => ({
          conversationId: c.id,
          title: c.annotations?.title || c.state?.summary || 'Untitled',
          runState: c.state?.runState || 'RUN_STATE_IDLE',
          updateTime: c.state?.updateTime || c.metadata?.createTime || '',
          tags: c.metadata?.tags || [],
          source: 'antigravity',
        }));
      } catch {
        // fallback to local history
      }
    }

    const mergedMap = new Map();
    for (const live of liveConversations) {
      mergedMap.set(live.conversationId, live);
    }
    for (const item of localHistory) {
      if (!item.conversationId) continue;
      const existing = mergedMap.get(item.conversationId);
      if (existing) {
        mergedMap.set(item.conversationId, {
          ...existing,
          tabTitle: item.tabTitle || '',
          tabUrl: item.tabUrl || '',
          model: item.model || '',
          inboxDir: item.inboxDir || '',
          fromChrome: true,
        });
      } else {
        mergedMap.set(item.conversationId, { ...item, fromChrome: true });
      }
    }

    const sorted = Array.from(mergedMap.values()).sort((a, b) => {
      const ta = Date.parse(a.updateTime || a.createdAt || 0) || 0;
      const tb = Date.parse(b.updateTime || b.createdAt || 0) || 0;
      return tb - ta;
    });

    return sendJson(req, res, 200, {
      ok: true,
      version: BRIDGE_VERSION,
      conversations: sorted.slice(0, 30),
    });
  }

  const msgMatch = pathname.match(/^\/conversation\/([^/]+)\/messages$/);
  if (req.method === 'GET' && msgMatch) {
    const id = decodeURIComponent(msgMatch[1]);
    if (!isSafeConversationId(id)) {
      return sendJson(req, res, 400, { ok: false, error: 'Invalid conversation ID' });
    }

    let title = '';
    let runState = 'RUN_STATE_IDLE';
    let updateTime = '';

    if (hasConversationService()) {
      try {
        const resp = await callConversationService('GetConversation', { conversationId: id });
        const conv = resp.conversation || resp;
        title = conv.annotations?.title || conv.state?.summary || '';
        runState = conv.state?.runState || 'RUN_STATE_IDLE';
        updateTime = conv.state?.updateTime || '';
      } catch {
        // ignore and still return transcript
      }
    }

    const transcript = readTranscriptMessages(id);
    return sendJson(req, res, 200, {
      ok: true,
      version: BRIDGE_VERSION,
      conversationId: id,
      title,
      runState,
      updateTime,
      ...transcript,
    });
  }

  if (req.method === 'GET' && pathname.startsWith('/conversation/')) {
    const id = decodeURIComponent(pathname.slice('/conversation/'.length));
    if (!isSafeConversationId(id)) {
      return sendJson(req, res, 400, { ok: false, error: 'Invalid conversation ID' });
    }
    if (hasConversationService()) {
      try {
        const resp = await callConversationService('GetConversation', { conversationId: id });
        const conv = resp.conversation || resp;
        return sendJson(req, res, 200, {
          ok: true,
          conversationId: id,
          title: conv.annotations?.title || conv.state?.summary || '',
          runState: conv.state?.runState || 'RUN_STATE_IDLE',
          updateTime: conv.state?.updateTime || '',
        });
      } catch {
        // fallback
      }
    }
    const meta = await runCommand('agentapi', ['get-conversation-metadata', id]);
    if (meta.code === 0) {
      try {
        return sendJson(req, res, 200, { ok: true, conversationId: id, metadata: JSON.parse(meta.stdout) });
      } catch {
        return sendJson(req, res, 200, { ok: true, conversationId: id, raw: meta.stdout.trim() });
      }
    }
    return sendJson(req, res, 404, { ok: false, error: meta.stderr || 'Conversation not found' });
  }

  if (req.method === 'POST' && pathname === '/ask') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    const tabSlug = slugify(payload.title || payload.tab?.title || payload.prompt || 'tab');
    const sessionDir = path.join(config.inboxDir, `${stamp}_${tabSlug}`);
    fs.mkdirSync(sessionDir, { recursive: true });

    const files = {};
    if (payload.pageText) {
      files.pageTextPath = path.join(sessionDir, 'page.txt');
      fs.writeFileSync(files.pageTextPath, String(payload.pageText), 'utf8');
    }
    if (Array.isArray(payload.allTabs) && payload.allTabs.length > 0) {
      files.tabsPath = path.join(sessionDir, 'tabs.json');
      fs.writeFileSync(files.tabsPath, JSON.stringify(payload.allTabs, null, 2), 'utf8');
    }
    if (payload.screenshotDataUrl && typeof payload.screenshotDataUrl === 'string') {
      const m = payload.screenshotDataUrl.match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
      if (m) {
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
        files.screenshotPath = path.join(sessionDir, `screenshot.${ext}`);
        fs.writeFileSync(files.screenshotPath, Buffer.from(m[2], 'base64'));
      }
    }

    const briefPath = path.join(sessionDir, 'brief.md');
    fs.writeFileSync(briefPath, buildBriefMarkdown(payload, files), 'utf8');

    const metaToSave = { ...payload };
    delete metaToSave.screenshotDataUrl;
    delete metaToSave.pageText;
    fs.writeFileSync(path.join(sessionDir, 'meta.json'), JSON.stringify({ ...metaToSave, files, briefPath }, null, 2), 'utf8');

    try {
      const result = await dispatchToAntigravity({
        targetMode: payload.targetMode || 'new',
        conversationId: payload.conversationId || '',
        model: payload.model || 'pro',
        title: payload.title || (payload.tab?.title ? `Chrome: ${payload.tab.title}` : 'Chrome Session'),
        briefPath,
        payload,
      });

      const record = {
        conversationId: result.conversationId,
        title: result.title,
        tabTitle: payload.tab?.title || '',
        tabUrl: payload.tab?.url || '',
        model: payload.model || 'pro',
        controls: payload.controls || {},
        briefPath,
        inboxDir: sessionDir,
        backend: result.backend,
        createdAt: now.toISOString(),
        updateTime: now.toISOString(),
        runState: result.runState || 'RUN_STATE_RUNNING',
      };
      appendHistory(record);

      return sendJson(req, res, 200, {
        ok: true,
        ...record,
        rawOutput: result.rawOutput || '',
      });
    } catch (err) {
      return sendJson(req, res, 502, {
        ok: false,
        error: err.message,
        briefPath,
        inboxDir: sessionDir,
      });
    }
  }

  return sendJson(req, res, 404, { ok: false, error: 'Not found' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('[ask-antigravity] Unhandled error:', err);
    if (!res.headersSent) {
      sendJson(req, res, 500, { ok: false, error: err.message });
    }
  });
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`[ask-antigravity] Bridge v${BRIDGE_VERSION} listening on http://127.0.0.1:${config.port}`);
  console.log(`[ask-antigravity] Workspace: ${config.workspaceDir}`);
});
