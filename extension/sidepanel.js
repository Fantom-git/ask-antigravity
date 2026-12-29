// Ask Antigravity v3.3 — Minimalistic Live-Synced Side Panel
// Features: Markdown Tables + Copy Buttons, Custom /Slash Commands, Selective Multi-Tab & Tab-Group Picker, Auto User Greeting

const REQUIRED_BRIDGE_MAJOR = 3;

const GROUP_COLOR_HEX = {
  grey: '#9aa0a6',
  blue: '#60a5fa',
  red: '#f87171',
  yellow: '#fbbf24',
  green: '#34d399',
  pink: '#f472b6',
  purple: '#c084fc',
  cyan: '#22d3ee',
  orange: '#fb923c',
};

const state = {
  bridgeUrl: 'http://127.0.0.1:47391',
  token: '',
  displayNameOverride: '',
  profileLabel: 'Default',
  detectedUserName: '',
  online: false,
  authError: false,
  bridgeVersion: '',
  activeConversationId: '',
  conversations: [],
  messages: [],
  runState: 'RUN_STATE_IDLE',
  liveProgress: null,
  activeTab: null,
  attachTab: true,
  windowTabs: [],
  windowGroups: [],
  selectedTabIds: new Set(),
  selectedGroupTitle: '',
  selectionText: '',
  customSlashCommands: [],
  model: 'pro',
  sending: false,
  pendingUntilMs: 0,
  lastRenderKey: '',
  lastProgressKey: '',
  pollTimer: null,
  heartbeatTimer: null,
};

const PRESETS = {
  extract: {
    controls: { debugDump: true, summarizeToFile: true, twoWayExplore: false, runAutomation: false, readOnlyQa: false },
    prompt: 'Extract all structured data from this tab via debugging mode into JSON + CSV files in research_and_qa/, and write a clean Markdown summary.',
  },
  network: {
    controls: { debugDump: true, summarizeToFile: true, twoWayExplore: false, runAutomation: false, readOnlyQa: false },
    prompt: 'Inspect the network/API payloads and page state on this tab, dump any large responses to files in research_and_qa/, and summarize the key data.',
  },
  explore: {
    controls: { debugDump: true, summarizeToFile: true, twoWayExplore: true, runAutomation: false, readOnlyQa: false },
    prompt: 'Explore this live tab (scroll, expand sections, or inspect linked items), collect the data to disk, and compile a clear summary report.',
  },
  automate: {
    controls: { debugDump: true, summarizeToFile: true, twoWayExplore: true, runAutomation: true, readOnlyQa: false },
    prompt: 'Extract the structured data from this tab, summarize it to a file, and create a reusable automation script in scripts/ so I can repeat this workflow.',
  },
  qa: {
    controls: { debugDump: false, summarizeToFile: false, twoWayExplore: false, runAutomation: false, readOnlyQa: true },
    prompt: '',
  },
};

const BUILTIN_SLASH = [
  { cmd: '/extract', desc: 'Debug dump + Markdown summary & CSV', preset: 'extract' },
  { cmd: '/network', desc: 'Inspect API / network payloads to file', preset: 'network' },
  { cmd: '/explore', desc: 'Two-way live tab explore & compile', preset: 'explore' },
  { cmd: '/automate', desc: 'Build a reusable automation script', preset: 'automate' },
  { cmd: '/qa', desc: 'Read-only Q&A (no page interaction)', preset: 'qa' },
  { cmd: '/new', desc: 'Start a fresh Antigravity chat', special: 'new' },
];

const $ = (id) => document.getElementById(id);

function setGreeting() {
  const name = (state.displayNameOverride || state.detectedUserName || '').trim();
  const h = new Date().getHours();
  let text;
  if (h < 12) text = name ? `Good morning, ${name}` : 'Good morning';
  else if (h < 18) text = name ? `What’s the mission, ${name}?` : 'What’s the mission?';
  else text = name ? `Good evening, ${name}` : 'Good evening';
  $('heroGreeting').textContent = text;
}

function getAllSlashCommands() {
  const custom = state.customSlashCommands.map((c) => ({
    cmd: c.cmd.startsWith('/') ? c.cmd : '/' + c.cmd,
    desc: c.desc || 'Custom command',
    preset: c.preset || 'extract',
    prompt: c.prompt || '',
    isCustom: true,
  }));
  return [...custom, ...BUILTIN_SLASH];
}

function getControls() {
  return {
    debugDump: $('ctrlDebugDump').checked,
    summarizeToFile: $('ctrlSummarize').checked,
    twoWayExplore: $('ctrlExplore').checked,
    runAutomation: $('ctrlAutomation').checked,
    readOnlyQa: $('ctrlReadOnly').checked,
  };
}

function setControls(c) {
  $('ctrlDebugDump').checked = Boolean(c.debugDump);
  $('ctrlSummarize').checked = Boolean(c.summarizeToFile);
  $('ctrlExplore').checked = Boolean(c.twoWayExplore);
  $('ctrlAutomation').checked = Boolean(c.runAutomation);
  $('ctrlReadOnly').checked = Boolean(c.readOnlyQa);
  updateModeBadge();
}

function updateModeBadge() {
  const c = getControls();
  const tags = [];
  if (c.readOnlyQa) {
    tags.push('Read-Only');
  } else {
    if (c.debugDump) tags.push('Debug');
    if (c.summarizeToFile) tags.push('File');
    if (c.twoWayExplore) tags.push('Explore');
    if (c.runAutomation) tags.push('Auto');
  }
  $('modeMicroBadge').textContent = tags.length ? tags.slice(0, 2).join(' · ') + (tags.length > 2 ? ` +${tags.length - 2}` : '') : 'Chat';
}

function updateModelUI() {
  $('modelLabel').textContent = state.model === 'flash_lite' ? 'Lite' : state.model === 'flash' ? 'Flash' : 'Pro';
  document.querySelectorAll('#modelPopover .menu-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.model === state.model);
  });
}

function updateSendReady() {
  $('sendBtn').classList.toggle('ready', $('promptInput').value.trim().length > 0);
}

async function loadSettings() {
  let defaults = { bridgeUrl: 'http://127.0.0.1:47391', token: '' };
  try {
    const resp = await fetch(chrome.runtime.getURL('defaults.json'));
    if (resp.ok) defaults = await resp.json();
  } catch {
    // ignore
  }
  const stored = await chrome.storage.local.get([
    'bridgeUrl',
    'token',
    'displayName',
    'profileLabel',
    'lastConversationId',
    'customSlashCommands',
  ]);
  state.bridgeUrl = (stored.bridgeUrl || defaults.bridgeUrl || 'http://127.0.0.1:47391').replace(/\/+$/, '');
  state.token = stored.token || defaults.token || '';
  state.displayNameOverride = stored.displayName || '';
  state.profileLabel = (stored.profileLabel || 'Default').trim() || 'Default';
  state.customSlashCommands = Array.isArray(stored.customSlashCommands) ? stored.customSlashCommands : [];
  if (stored.lastConversationId) state.activeConversationId = stored.lastConversationId;

  $('bridgeUrlInput').value = state.bridgeUrl;
  $('tokenInput').value = state.token;
  $('displayNameInput').value = state.displayNameOverride;
  $('profileLabelInput').value = state.profileLabel;
  renderCustomSlashList();
  setGreeting();
}

async function saveCustomSlashCommands() {
  await chrome.storage.local.set({ customSlashCommands: state.customSlashCommands });
  renderCustomSlashList();
}

function renderCustomSlashList() {
  const container = $('customSlashList');
  if (!state.customSlashCommands.length) {
    container.innerHTML = '<div class="empty-mini">No custom commands yet. Add one below (e.g. /case, /pr, /table).</div>';
    return;
  }
  container.innerHTML = '';
  state.customSlashCommands.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'custom-slash-row';
    row.innerHTML = `
      <div class="custom-slash-meta">
        <div class="custom-slash-name">${escapeHtml(item.cmd)}</div>
        <div class="custom-slash-desc" title="${escapeHtml(item.prompt)}">${escapeHtml(item.desc || item.prompt)}</div>
      </div>
      <button class="close-x" type="button" title="Delete command">×</button>
    `;
    row.querySelector('button').addEventListener('click', async () => {
      state.customSlashCommands.splice(idx, 1);
      await saveCustomSlashCommands();
    });
    container.appendChild(row);
  });
}

async function apiFetch(path, options = {}) {
  const headers = {
    'X-Ask-Antigravity-Token': state.token,
    ...(options.headers || {}),
  };
  const resp = await fetch(`${state.bridgeUrl}${path}`, { ...options, headers });
  const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

function showToast(msg, isErr = false) {
  const el = $('toastBar');
  if (!msg) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.className = isErr ? 'toast-bar err' : 'toast-bar';
  setTimeout(() => {
    if (el.textContent === msg) el.classList.add('hidden');
  }, 3800);
}

function majorVersion(ver) {
  return parseInt(String(ver || '0').split('.')[0], 10) || 0;
}

async function checkBridgeHealth() {
  const btn = $('syncBtn');
  const banner = $('versionBanner');
  try {
    const data = await apiFetch('/health');
    state.online = Boolean(data.ok && data.authenticated);
    state.authError = Boolean(data.ok && !data.authenticated);
    state.bridgeVersion = data.version || '1.0.0';
    if (data.userName && data.userName !== state.detectedUserName) {
      state.detectedUserName = data.userName;
      setGreeting();
    }
    const isOutdated = state.online && majorVersion(state.bridgeVersion) < REQUIRED_BRIDGE_MAJOR;

    if (!state.online) {
      btn.className = 'dot-btn offline';
      btn.title = 'Auth token mismatch — open Settings (⋮)';
      banner.classList.add('hidden');
    } else if (isOutdated) {
      btn.className = 'dot-btn stale';
      btn.title = `Bridge v${state.bridgeVersion} running — toggle plugin Off → On for v3 live sync`;
      banner.textContent = `Bridge v${state.bridgeVersion} is running — toggle "Ask Antigravity" Off → On once in Antigravity Plugins for live sync.`;
      banner.classList.remove('hidden');
    } else {
      btn.className = 'dot-btn online';
      const profInfo = Array.isArray(data.connectedProfiles) && data.connectedProfiles.length > 1
        ? ` · ${data.connectedProfiles.length} Chrome profiles`
        : '';
      btn.title = `Connected · Bridge v${state.bridgeVersion}${profInfo}`;
      banner.classList.add('hidden');
    }
    renderChatView(false);
    return state.online;
  } catch {
    state.online = false;
    state.authError = false;
    state.bridgeVersion = '';
    btn.className = 'dot-btn offline';
    btn.title = 'Bridge offline — follow setup steps';
    banner.classList.add('hidden');
    renderChatView(false);
    return false;
  }
}

async function loadConversations() {
  if (!state.online) return;
  try {
    const data = await apiFetch('/conversations');
    state.conversations = data.conversations || [];
    const sel = $('chatSelect');
    const prev = state.activeConversationId;
    sel.innerHTML = '';

    const newOpt = document.createElement('option');
    newOpt.value = '';
    newOpt.textContent = 'New chat';
    sel.appendChild(newOpt);

    for (const c of state.conversations) {
      if (!c.conversationId) continue;
      const opt = document.createElement('option');
      opt.value = c.conversationId;
      const prefix = c.runState === 'RUN_STATE_RUNNING' ? '● ' : '';
      opt.textContent = `${prefix}${c.title || c.conversationId.slice(0, 8)}`;
      sel.appendChild(opt);
    }

    if (prev && state.conversations.some((c) => c.conversationId === prev)) sel.value = prev;
    else if (!prev) sel.value = '';
  } catch {
    // ignore
  }
}

async function syncActiveConversation(forceScroll = false) {
  if (!state.online || !state.activeConversationId) {
    renderChatView(forceScroll);
    return;
  }

  if (majorVersion(state.bridgeVersion) < REQUIRED_BRIDGE_MAJOR) {
    try {
      const meta = await apiFetch(`/conversation/${encodeURIComponent(state.activeConversationId)}`);
      state.runState = meta.runState || 'RUN_STATE_IDLE';
      renderChatView(forceScroll);
    } catch {
      // ignore
    }
    return;
  }

  try {
    const data = await apiFetch(`/conversation/${encodeURIComponent(state.activeConversationId)}/messages`);
    state.messages = data.messages || [];
    state.runState = data.runState || 'RUN_STATE_IDLE';
    state.liveProgress = data.liveProgress || null;
    renderChatView(forceScroll);
  } catch (err) {
    console.warn('syncActiveConversation error:', err);
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMarkdown(str) {
  let out = str;
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    if (/^file:\/\//i.test(url)) return `<span class="file-pill" title="${url}">${label}</span>`;
    if (/^https?:\/\//i.test(url)) return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    return `<span>${label}</span>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  return out;
}

function isTableSeparator(line) {
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line) {
  const cleaned = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return cleaned.split('|').map((cell) => cell.trim());
}

function renderMarkdown(md) {
  let src = escapeHtml(md || '');
  const codeBlocks = [];
  src = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    const trimmedCode = code.trimEnd();
    codeBlocks.push(
      `<div class="code-wrap"><div class="code-head"><span>${lang || 'code'}</span><button class="code-copy-btn" type="button">Copy</button></div><pre><code>${trimmedCode}</code></pre></div>`
    );
    return `\n@@CODEBLOCK_${idx}@@\n`;
  });

  const lines = src.split(/\r?\n/);
  const out = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) {
      closeList();
      continue;
    }
    if (/^@@CODEBLOCK_\d+@@$/.test(t)) {
      closeList();
      out.push(t);
      continue;
    }
    // GFM Markdown Table detection
    if (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      closeList();
      const headers = splitTableRow(t);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !/^@@CODEBLOCK_\d+@@$/.test(lines[i].trim())) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      i--; // outer loop increments
      const thead = `<thead><tr>${headers.map((h) => `<th>${formatInlineMarkdown(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${headers.map((_h, idx) => `<td>${formatInlineMarkdown(r[idx] || '')}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    if (/^---+$/.test(t)) {
      closeList();
      out.push('<hr/>');
      continue;
    }
    const h = t.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      closeList();
      out.push(`<h${h[1].length}>${formatInlineMarkdown(h[2])}</h${h[1].length}>`);
      continue;
    }
    const li = t.match(/^[-*•]\s+(.+)$/) || t.match(/^\d+\.\s+(.+)$/);
    if (li) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(li[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${formatInlineMarkdown(t)}</p>`);
  }
  closeList();

  let html = out.join('');
  codeBlocks.forEach((b, i) => {
    html = html.replace(`@@CODEBLOCK_${i}@@`, b);
  });
  return html;
}

async function copyTextToClipboard(text, btn, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied ✓';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = defaultLabel;
      btn.classList.remove('copied');
    }, 1600);
  } catch {
    showToast('Copy failed', true);
  }
}

function formatAgeSeconds(iso) {
  if (!iso) return null;
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms) || ms < 0) return 0;
  return Math.floor(ms / 1000);
}

function formatDuration(sec) {
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function isTurnActive() {
  if (state.sending) return true;
  if (state.runState === 'RUN_STATE_RUNNING') return true;
  if (Date.now() < state.pendingUntilMs) return true;
  const lastMsg = state.messages[state.messages.length - 1];
  const p = state.liveProgress;
  if (lastMsg && lastMsg.role === 'user' && p && (p.stepCount > 0 || p.totalToolCalls > 0)) {
    const age = formatAgeSeconds(p.lastActivityAt || p.turnStartedAt);
    if (age !== null && age < 600) return true;
  }
  return false;
}

function renderProgressCard() {
  const card = $('progressCard');
  const isRunning = isTurnActive();
  card.classList.toggle('hidden', !isRunning);
  if (!isRunning) return;

  const p = state.liveProgress || {};
  const timeline = Array.isArray(p.timeline) ? p.timeline : [];
  const checklist = Array.isArray(p.checklist) ? p.checklist : [];
  const lastTool = timeline.length ? timeline[timeline.length - 1].label : '';

  let headline = 'Thinking…';
  if (state.sending) headline = 'Sending to Antigravity…';
  else if (p.focus) headline = p.focus;
  else if (lastTool) headline = lastTool;
  else if (p.stepCount > 0) headline = `Working (step ${p.stepCount})…`;
  $('progressHeadline').textContent = headline;

  const ageSec = formatAgeSeconds(p.lastActivityAt || p.turnStartedAt);
  const hbEl = $('progressHeartbeat');
  const dotEl = $('progressDot');
  if (state.sending) {
    hbEl.textContent = 'dispatching';
    hbEl.className = 'progress-heartbeat';
    dotEl.className = 'pulse-ring';
  } else if (ageSec !== null) {
    if (ageSec >= 90) {
      hbEl.textContent = `${formatDuration(ageSec)} idle · check Agy`;
      hbEl.className = 'progress-heartbeat warn';
      dotEl.className = 'pulse-ring warn';
    } else {
      const stepTag = p.totalToolCalls ? `${p.totalToolCalls} ops · ` : '';
      hbEl.textContent = `${stepTag}${ageSec <= 2 ? 'live' : `${formatDuration(ageSec)} ago`}`;
      hbEl.className = 'progress-heartbeat';
      dotEl.className = 'pulse-ring';
    }
  } else {
    hbEl.textContent = 'live';
    hbEl.className = 'progress-heartbeat';
    dotEl.className = 'pulse-ring';
  }

  const thinkEl = $('progressThinking');
  if (p.thinking) {
    thinkEl.textContent = p.thinking;
    thinkEl.classList.remove('hidden');
  } else {
    thinkEl.classList.add('hidden');
  }

  const checkEl = $('progressChecklist');
  if (checklist.length) {
    checkEl.innerHTML = checklist
      .map((s) => {
        const mark = s.status === 'done' ? '✓' : s.status === 'in_progress' ? '●' : s.status === 'failed' ? '✕' : '○';
        return `<div class="check-step ${escapeHtml(s.status)}"><span class="check-mark">${mark}</span><span>${escapeHtml(s.title)}</span></div>`;
      })
      .join('');
    checkEl.classList.remove('hidden');
  } else {
    checkEl.classList.add('hidden');
  }

  const tlEl = $('progressTimeline');
  if (timeline.length) {
    const recent = timeline.slice(-5);
    tlEl.innerHTML = recent
      .map((item, idx) => {
        const isLatest = idx === recent.length - 1;
        const timeStr = item.at ? new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        return `<div class="tl-row ${isLatest ? 'latest' : ''}"><span class="tl-label">${isLatest ? '▸ ' : '✓ '}${escapeHtml(item.label)}</span><span class="tl-time">${timeStr}</span></div>`;
      })
      .join('');
    tlEl.classList.remove('hidden');
  } else {
    tlEl.classList.add('hidden');
  }
}

function renderChatView(forceScroll = false) {
  const setup = $('setupCard');
  const empty = $('emptyState');
  const list = $('messagesList');
  const stream = $('chatStream');

  const showSetup = !state.online && state.messages.length === 0;
  setup.classList.toggle('hidden', !showSetup);
  if (showSetup) {
    $('setupSub').textContent = state.authError
      ? 'Bridge is running, but the auth token does not match (re-run node install.mjs or update Settings ⋮).'
      : 'Local Antigravity bridge is not reachable yet.';
  }

  const isNewChat = !showSetup && !state.activeConversationId && state.messages.length === 0;
  empty.classList.toggle('hidden', !isNewChat);
  list.classList.toggle('hidden', showSetup || isNewChat);

  renderProgressCard();

  const renderKey = JSON.stringify({
    id: state.activeConversationId,
    count: state.messages.length,
    last: state.messages[state.messages.length - 1]?.text?.length || 0,
    runState: state.runState,
  });
  if (renderKey === state.lastRenderKey && !forceScroll) return;
  state.lastRenderKey = renderKey;

  const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 100;

  list.innerHTML = '';
  for (const m of state.messages) {
    const row = document.createElement('div');
    row.className = `msg ${m.role}`;

    if (m.role === 'assistant' && (m.toolCount > 0 || m.thinkingSummary)) {
      const det = document.createElement('details');
      det.className = 'steps-disclosure';
      const label = m.toolCount > 0 ? `${m.toolCount} step${m.toolCount === 1 ? '' : 's'} · thought process` : 'Thought process';
      const bodyParts = [];
      if (m.thinkingSummary) bodyParts.push(`<div class="steps-disclosure-think">${escapeHtml(m.thinkingSummary)}</div>`);
      if (Array.isArray(m.recentTools) && m.recentTools.length) {
        bodyParts.push(`<div class="steps-disclosure-list">${m.recentTools.map((t) => `<div>✓ ${escapeHtml(t)}</div>`).join('')}</div>`);
      }
      det.innerHTML = `<summary>${label} ▾</summary><div class="steps-disclosure-body">${bodyParts.join('')}</div>`;
      row.appendChild(det);
    }

    const bubble = document.createElement('div');
    bubble.className = m.role === 'assistant' ? 'msg-bubble md' : 'msg-bubble';
    if (m.role === 'assistant') {
      bubble.innerHTML = renderMarkdown(m.text);
      bubble.querySelectorAll('.code-wrap').forEach((wrap) => {
        const copyBtn = wrap.querySelector('.code-copy-btn');
        const codeEl = wrap.querySelector('pre code');
        if (copyBtn && codeEl) {
          copyBtn.addEventListener('click', () => copyTextToClipboard(codeEl.textContent || '', copyBtn, 'Copy'));
        }
      });
    } else {
      bubble.textContent = m.text;
    }
    row.appendChild(bubble);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    if (m.role === 'user' && m.tabTitle) {
      const tag = document.createElement('span');
      tag.className = 'msg-tag';
      tag.title = m.tabUrl || '';
      tag.textContent = m.tabTitle;
      meta.appendChild(tag);
    }
    if (m.role === 'assistant') {
      const copyReplyBtn = document.createElement('button');
      copyReplyBtn.type = 'button';
      copyReplyBtn.className = 'copy-reply-btn';
      copyReplyBtn.textContent = 'Copy';
      copyReplyBtn.addEventListener('click', () => copyTextToClipboard(m.text || '', copyReplyBtn, 'Copy'));
      meta.appendChild(copyReplyBtn);
    }
    if (m.createdAt) {
      const tSpan = document.createElement('span');
      tSpan.textContent = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      meta.appendChild(tSpan);
    }
    if (meta.childNodes.length) row.appendChild(meta);

    list.appendChild(row);
  }

  if (forceScroll || nearBottom) {
    stream.scrollTop = stream.scrollHeight;
  }
}

function scheduleNextPoll() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  const ms = isTurnActive() ? 1500 : 4000;
  state.pollTimer = setTimeout(async () => {
    if (state.online) {
      if (majorVersion(state.bridgeVersion) < REQUIRED_BRIDGE_MAJOR) await checkBridgeHealth();
      if (state.activeConversationId) await syncActiveConversation(false);
      await loadConversations();
    } else {
      const ok = await checkBridgeHealth();
      if (ok) {
        await loadConversations();
        await syncActiveConversation(false);
      }
    }
    scheduleNextPoll();
  }, ms);
}

function startHeartbeatTicker() {
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = setInterval(() => {
    if (isTurnActive()) renderProgressCard();
  }, 1000);
}

// Selective Multi-Tab & Chrome Tab-Group Picker
async function refreshTabPicker() {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const groups = chrome.tabGroups?.query ? await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT }) : [];
    state.windowTabs = tabs;
    state.windowGroups = groups;

    // Remove closed tab IDs from selection
    const validIds = new Set(tabs.map((t) => t.id));
    for (const id of Array.from(state.selectedTabIds)) {
      if (!validIds.has(id)) state.selectedTabIds.delete(id);
    }

    renderTabPickerUI();
    updateSharingLabel();
  } catch {
    // ignore
  }
}

function renderTabPickerUI() {
  const groupWrap = $('groupChips');
  const listWrap = $('tabPickerList');
  const groupMap = new Map(state.windowGroups.map((g) => [g.id, g]));

  // Render Chrome Tab Group quick-select pills
  if (state.windowGroups.length > 0) {
    groupWrap.innerHTML = '';
    for (const g of state.windowGroups) {
      const memberTabs = state.windowTabs.filter((t) => t.groupId === g.id);
      if (!memberTabs.length) continue;
      const allSelected = memberTabs.every((t) => state.selectedTabIds.has(t.id));
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `group-chip${allSelected ? ' active' : ''}`;
      const dotColor = GROUP_COLOR_HEX[g.color] || '#60a5fa';
      chip.innerHTML = `<span class="grp-dot" style="background:${dotColor}"></span><span>${escapeHtml(g.title || 'Group')} (${memberTabs.length})</span>`;
      chip.addEventListener('click', () => {
        if (allSelected) {
          memberTabs.forEach((t) => state.selectedTabIds.delete(t.id));
          if (state.selectedGroupTitle === g.title) state.selectedGroupTitle = '';
        } else {
          state.attachTab = true;
          $('sharingRow').classList.remove('detached');
          memberTabs.forEach((t) => state.selectedTabIds.add(t.id));
          state.selectedGroupTitle = g.title || 'Tab Group';
        }
        renderTabPickerUI();
        updateSharingLabel();
      });
      groupWrap.appendChild(chip);
    }
    groupWrap.classList.toggle('hidden', groupWrap.children.length === 0);
  } else {
    groupWrap.classList.add('hidden');
  }

  // Render individual open tab checkboxes
  listWrap.innerHTML = '';
  for (const t of state.windowTabs) {
    const row = document.createElement('label');
    row.className = 'tab-pick-row';
    const checked = state.selectedTabIds.has(t.id);
    const grp = groupMap.get(t.groupId);
    const badge = grp ? grp.title || grp.color : t.active ? 'active' : '';
    row.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <span class="tab-pick-title" title="${escapeHtml(t.url || '')}">${escapeHtml(t.title || t.url || 'Untitled')}</span>
      ${badge ? `<span class="tab-pick-badge">${escapeHtml(badge)}</span>` : ''}
    `;
    row.querySelector('input').addEventListener('change', (e) => {
      if (e.target.checked) {
        state.attachTab = true;
        $('sharingRow').classList.remove('detached');
        state.selectedTabIds.add(t.id);
      } else {
        state.selectedTabIds.delete(t.id);
      }
      state.selectedGroupTitle = '';
      renderTabPickerUI();
      updateSharingLabel();
    });
    listWrap.appendChild(row);
  }
}

function updateSharingLabel() {
  const cleanTitle = (state.activeTab?.title || 'current tab').slice(0, 34);
  if (!state.attachTab) {
    $('sharingLabel').textContent = 'Tab detached · click to share';
    $('sharingRow').classList.add('detached');
    return;
  }
  $('sharingRow').classList.remove('detached');
  const extraCount = state.selectedTabIds.size;
  if (extraCount > 0 && state.selectedGroupTitle) {
    $('sharingLabel').textContent = `Group “${state.selectedGroupTitle}” (${extraCount} tab${extraCount === 1 ? '' : 's'})`;
  } else if (extraCount > 1) {
    $('sharingLabel').textContent = `Sharing ${extraCount} selected tabs`;
  } else if (extraCount === 1) {
    const picked = state.windowTabs.find((t) => state.selectedTabIds.has(t.id));
    $('sharingLabel').textContent = `Sharing “${(picked?.title || cleanTitle).slice(0, 34)}”`;
  } else {
    $('sharingLabel').textContent = `Sharing “${cleanTitle}”`;
  }
}

async function refreshActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;
    state.activeTab = tab;
    updateSharingLabel();
    $('suggestExtractText').textContent = tab.title
      ? `Extract data from “${tab.title.slice(0, 26)}”`
      : 'Extract & summarize this page';

    if (tab.id && tab.url && /^https?:\/\//i.test(tab.url)) {
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => window.getSelection()?.toString()?.trim() || '',
        });
        if (result) state.selectionText = result;
      } catch {
        // restricted tab
      }
    }
    renderSelectionRow();
  } catch {
    // ignore
  }
}

function renderSelectionRow() {
  const row = $('selectionRow');
  if (state.selectionText) {
    row.classList.remove('hidden');
    $('selectionText').textContent = `Selection (${state.selectionText.length} chars)`;
  } else {
    row.classList.add('hidden');
  }
}

async function captureContext() {
  const tab = state.activeTab;
  let pageText = '';
  let screenshotDataUrl = '';
  let allTabs = [];

  if (!state.attachTab) return { pageText, screenshotDataUrl, allTabs };

  if ($('attachPageText').checked && tab?.id && tab.url && /^https?:\/\//i.test(tab.url)) {
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const sel = window.getSelection()?.toString()?.trim() || '';
          const bodyText = (document.querySelector('main') || document.body)?.innerText || '';
          return { sel, text: bodyText.slice(0, 120000) };
        },
      });
      if (result?.sel && !state.selectionText) state.selectionText = result.sel;
      pageText = result?.text || '';
    } catch {
      // ignore
    }
  }

  if ($('attachScreenshot').checked && tab?.windowId) {
    try {
      screenshotDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch {
      // ignore
    }
  }

  if (state.selectedTabIds.size > 0) {
    const groupMap = new Map(state.windowGroups.map((g) => [g.id, g.title || g.color]));
    allTabs = state.windowTabs
      .filter((t) => state.selectedTabIds.has(t.id))
      .map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        active: t.active,
        group: groupMap.get(t.groupId) || '',
      }));
  }

  return { pageText, screenshotDataUrl, allTabs };
}

function autoResize() {
  const ta = $('promptInput');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 130) + 'px';
  updateSendReady();
}

function closePopovers() {
  $('plusPopover').classList.add('hidden');
  $('modelPopover').classList.add('hidden');
  $('slashMenu').classList.add('hidden');
  $('plusBtn').classList.remove('open');
  $('modelBtn').classList.remove('open');
}

function executeSlashItem(item) {
  if (item.special === 'new') {
    $('promptInput').value = '';
    autoResize();
    selectConversation('');
    return;
  }
  const preset = PRESETS[item.preset || 'extract'];
  if (preset) setControls(preset.controls);
  $('promptInput').value = item.prompt || (preset ? preset.prompt : '');
  autoResize();
  $('promptInput').focus();
}

function renderSlashMenu(query) {
  const menu = $('slashMenu');
  const q = query.toLowerCase();
  const matches = getAllSlashCommands().filter((c) => c.cmd.toLowerCase().startsWith(q));
  if (!matches.length) {
    menu.classList.add('hidden');
    return;
  }
  menu.innerHTML = '';
  for (const item of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slash-item';
    btn.innerHTML = `<span class="slash-cmd">${escapeHtml(item.cmd)}</span><span class="slash-desc">${escapeHtml(item.desc)}</span>`;
    btn.addEventListener('click', () => {
      menu.classList.add('hidden');
      executeSlashItem(item);
    });
    menu.appendChild(btn);
  }
  menu.classList.remove('hidden');
}

async function selectConversation(convId) {
  state.activeConversationId = convId || '';
  state.messages = [];
  state.runState = 'RUN_STATE_IDLE';
  state.liveProgress = null;
  state.lastRenderKey = '';
  $('chatSelect').value = state.activeConversationId;
  await chrome.storage.local.set({ lastConversationId: state.activeConversationId });

  if (state.activeConversationId) await syncActiveConversation(true);
  else renderChatView(true);
  scheduleNextPoll();
}

async function handleSend() {
  const prompt = $('promptInput').value.trim();
  const controls = getControls();
  if (!prompt && !Object.values(controls).some(Boolean)) return;

  const exactSlash = getAllSlashCommands().find((c) => c.cmd.toLowerCase() === prompt.toLowerCase());
  if (exactSlash) {
    closePopovers();
    executeSlashItem(exactSlash);
    return;
  }

  if (!state.online) {
    const ok = await checkBridgeHealth();
    if (!ok) {
      showToast('Bridge offline — enable Ask Antigravity plugin', true);
      return;
    }
  }

  closePopovers();
  state.sending = true;
  $('sendBtn').disabled = true;

  const tabSnap = state.attachTab ? state.activeTab : null;
  state.messages.push({
    id: `opt-${Date.now()}`,
    role: 'user',
    text: prompt || 'Run selected command controls on this tab',
    tabTitle: state.selectedGroupTitle
      ? `Group: ${state.selectedGroupTitle}`
      : state.selectedTabIds.size > 1
        ? `${state.selectedTabIds.size} Chrome tabs`
        : tabSnap?.title || '',
    tabUrl: tabSnap?.url || '',
    createdAt: new Date().toISOString(),
  });
  state.runState = 'RUN_STATE_RUNNING';
  state.pendingUntilMs = Date.now() + 8000;
  state.liveProgress = {
    focus: 'Starting Antigravity…',
    turnStartedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    timeline: [],
    checklist: [],
  };
  renderChatView(true);

  $('promptInput').value = '';
  autoResize();

  try {
    await refreshActiveTab();
    const { pageText, screenshotDataUrl, allTabs } = await captureContext();
    const isContinue = Boolean(state.activeConversationId);

    const payload = {
      targetMode: isContinue ? 'continue' : 'new',
      conversationId: isContinue ? state.activeConversationId : '',
      title:
        $('chatTitleInput').value.trim() ||
        (state.selectedGroupTitle
          ? `Chrome: ${state.selectedGroupTitle}`
          : state.attachTab && state.activeTab?.title
            ? `Chrome: ${state.activeTab.title.slice(0, 60)}`
            : prompt.slice(0, 50)),
      model: state.model,
      prompt,
      outputHint: $('outputHintInput').value.trim(),
      controls,
      selectedGroupTitle: state.selectedGroupTitle,
      tab: state.attachTab
        ? { id: state.activeTab?.id, title: state.activeTab?.title || '', url: state.activeTab?.url || '' }
        : {},
      selection: state.selectionText,
      pageText,
      screenshotDataUrl,
      allTabs,
    };

    const resp = await apiFetch('/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    state.selectionText = '';
    renderSelectionRow();
    $('chatTitleInput').value = '';

    if (resp.conversationId) {
      state.activeConversationId = resp.conversationId;
      await chrome.storage.local.set({ lastConversationId: resp.conversationId });
    }
    await loadConversations();
    if (state.activeConversationId) $('chatSelect').value = state.activeConversationId;
    scheduleNextPoll();
  } catch (err) {
    showToast(err.message, true);
    state.runState = 'RUN_STATE_IDLE';
  } finally {
    state.sending = false;
    $('sendBtn').disabled = false;
    renderChatView(false);
  }
}

async function checkPendingContextAction() {
  const { pendingContextAction } = await chrome.storage.session.get('pendingContextAction');
  if (!pendingContextAction) return;
  await chrome.storage.session.remove('pendingContextAction');

  if (pendingContextAction.selectionText) {
    state.selectionText = pendingContextAction.selectionText;
    renderSelectionRow();
  }
  if (pendingContextAction.actionId === 'ask-ag-debug-extract') applyPreset('extract');
  else if (pendingContextAction.actionId === 'ask-ag-explore') applyPreset('explore');
  else if (pendingContextAction.actionId === 'ask-ag-selection') {
    setControls(PRESETS.qa.controls);
    $('promptInput').value = 'Explain the highlighted selection from this page.';
    autoResize();
  }
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  setControls(preset.controls);
  $('promptInput').value = preset.prompt;
  autoResize();
  $('promptInput').focus();
}

function bindEvents() {
  $('newChatBtn').addEventListener('click', () => {
    selectConversation('');
    $('promptInput').focus();
  });

  $('chatSelect').addEventListener('change', (e) => selectConversation(e.target.value));
  $('progressToggle').addEventListener('click', () => $('progressCard').classList.toggle('collapsed'));

  $('syncBtn').addEventListener('click', async () => {
    const ok = await checkBridgeHealth();
    if (ok) {
      await loadConversations();
      await syncActiveConversation(false);
      showToast(`Synced · Bridge v${state.bridgeVersion}`);
    } else {
      showToast('Bridge offline', true);
    }
  });

  // Settings drawer + tabs
  $('settingsBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    closePopovers();
    $('settingsDrawer').classList.toggle('hidden');
  });
  $('closeSettingsBtn').addEventListener('click', () => $('settingsDrawer').classList.add('hidden'));

  $('tabGeneralBtn').addEventListener('click', () => {
    $('tabGeneralBtn').classList.add('active');
    $('tabSlashBtn').classList.remove('active');
    $('settingsGeneralPane').classList.remove('hidden');
    $('settingsSlashPane').classList.add('hidden');
  });
  $('tabSlashBtn').addEventListener('click', () => {
    $('tabSlashBtn').classList.add('active');
    $('tabGeneralBtn').classList.remove('active');
    $('settingsSlashPane').classList.remove('hidden');
    $('settingsGeneralPane').classList.add('hidden');
  });

  $('saveSettingsBtn').addEventListener('click', async () => {
    const url = $('bridgeUrlInput').value.trim().replace(/\/+$/, '');
    const tok = $('tokenInput').value.trim();
    const displayName = $('displayNameInput').value.trim();
    const profileLabel = $('profileLabelInput').value.trim() || 'Default';
    if (!/^http:\/\/127\.0\.0\.1:\d+$/i.test(url)) {
      $('settingsMsg').textContent = 'URL must be http://127.0.0.1:<port>';
      return;
    }
    state.bridgeUrl = url;
    state.token = tok;
    state.displayNameOverride = displayName;
    state.profileLabel = profileLabel;
    await chrome.storage.local.set({ bridgeUrl: url, token: tok, displayName, profileLabel });
    chrome.runtime.sendMessage({ type: 'WAKE_REVERSE_BRIDGE' }).catch(() => {});
    setGreeting();
    const ok = await checkBridgeHealth();
    $('settingsMsg').textContent = ok ? `Connected (v${state.bridgeVersion}) ✓` : 'Saved, bridge did not respond.';
    if (ok) {
      await loadConversations();
      await syncActiveConversation(false);
    }
  });

  $('resetSettingsBtn').addEventListener('click', async () => {
    await chrome.storage.local.remove(['bridgeUrl', 'token', 'displayName', 'profileLabel']);
    await loadSettings();
    const ok = await checkBridgeHealth();
    $('settingsMsg').textContent = ok ? `Reset & connected (v${state.bridgeVersion}) ✓` : 'Reset to defaults.';
  });

  // Setup wizard actions
  $('copyInstallBtn').addEventListener('click', (e) => {
    copyTextToClipboard('node install.mjs --setup-mcp', e.currentTarget, 'Copy install cmd');
  });
  $('retryConnectBtn').addEventListener('click', async () => {
    const ok = await checkBridgeHealth();
    if (ok) {
      await loadConversations();
      await syncActiveConversation(true);
      showToast('Connected ✓');
    } else {
      showToast('Still offline — enable plugin in Antigravity', true);
    }
  });
  const openRemoteDebug = () => chrome.tabs.create({ url: 'chrome://inspect/#remote-debugging' });
  $('openRemoteDebugBtn').addEventListener('click', openRemoteDebug);
  $('openDebugSettingsBtn').addEventListener('click', openRemoteDebug);

  // Custom Slash Commands CRUD + Export/Import
  $('addSlashBtn').addEventListener('click', async () => {
    let cmd = $('newSlashCmd').value.trim().toLowerCase().replace(/\s+/g, '-');
    const desc = $('newSlashDesc').value.trim();
    const prompt = $('newSlashPrompt').value.trim();
    const preset = $('newSlashPreset').value;
    if (!cmd || !prompt) {
      $('slashMsg').textContent = 'Enter both a /command and a prompt template.';
      return;
    }
    if (!cmd.startsWith('/')) cmd = '/' + cmd;
    state.customSlashCommands = state.customSlashCommands.filter((c) => c.cmd.toLowerCase() !== cmd);
    state.customSlashCommands.unshift({ cmd, desc: desc || cmd, prompt, preset });
    await saveCustomSlashCommands();
    $('newSlashCmd').value = '';
    $('newSlashDesc').value = '';
    $('newSlashPrompt').value = '';
    $('slashMsg').textContent = `Added ${cmd} ✓`;
  });

  $('exportSlashBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.customSlashCommands, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ask-antigravity-slash-commands.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  $('importSlashBtn').addEventListener('click', () => $('importSlashFile').click());
  $('importSlashFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) throw new Error('Expected JSON array');
      const cleaned = parsed
        .filter((x) => x && x.cmd && x.prompt)
        .map((x) => ({
          cmd: String(x.cmd).startsWith('/') ? String(x.cmd) : '/' + String(x.cmd),
          desc: String(x.desc || x.cmd),
          prompt: String(x.prompt),
          preset: String(x.preset || 'extract'),
        }));
      state.customSlashCommands = cleaned;
      await saveCustomSlashCommands();
      $('slashMsg').textContent = `Imported ${cleaned.length} commands ✓`;
    } catch (err) {
      $('slashMsg').textContent = `Import failed: ${err.message}`;
    }
    e.target.value = '';
  });

  // Popovers
  $('plusBtn').addEventListener('click', async (e) => {
    e.stopPropagation();
    const open = $('plusPopover').classList.contains('hidden');
    closePopovers();
    if (open) {
      await refreshTabPicker();
      $('plusPopover').classList.remove('hidden');
      $('plusBtn').classList.add('open');
    }
  });

  $('clearTabsBtn').addEventListener('click', () => {
    state.selectedTabIds.clear();
    state.selectedGroupTitle = '';
    renderTabPickerUI();
    updateSharingLabel();
  });

  $('modelBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = $('modelPopover').classList.contains('hidden');
    closePopovers();
    if (open) {
      $('modelPopover').classList.remove('hidden');
      $('modelBtn').classList.add('open');
    }
  });

  document.addEventListener('click', (e) => {
    if (
      !e.target.closest('.float-card') &&
      !e.target.closest('.plus-btn') &&
      !e.target.closest('.model-trigger') &&
      !e.target.closest('#settingsBtn') &&
      !e.target.closest('#tabToggleBtn')
    ) {
      closePopovers();
      $('settingsDrawer').classList.add('hidden');
    }
  });

  document.querySelectorAll('#modelPopover .menu-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.model = btn.dataset.model;
      updateModelUI();
      closePopovers();
    });
  });

  ['ctrlDebugDump', 'ctrlSummarize', 'ctrlExplore', 'ctrlAutomation', 'ctrlReadOnly'].forEach((id) => {
    $(id).addEventListener('change', () => {
      if (id === 'ctrlReadOnly' && $('ctrlReadOnly').checked) {
        $('ctrlExplore').checked = false;
        $('ctrlAutomation').checked = false;
      } else if ((id === 'ctrlExplore' || id === 'ctrlAutomation') && $(id).checked) {
        $('ctrlReadOnly').checked = false;
      }
      updateModeBadge();
    });
  });

  $('tabToggleBtn').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!state.attachTab) {
      state.attachTab = true;
      updateSharingLabel();
    } else {
      closePopovers();
      await refreshTabPicker();
      $('plusPopover').classList.remove('hidden');
      $('plusBtn').classList.add('open');
    }
  });

  $('detachTabBtn').addEventListener('click', () => {
    state.attachTab = false;
    state.selectedTabIds.clear();
    state.selectedGroupTitle = '';
    updateSharingLabel();
  });

  $('clearSelectionBtn').addEventListener('click', () => {
    state.selectionText = '';
    renderSelectionRow();
  });

  document.querySelectorAll('.suggest-pill').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  $('promptInput').addEventListener('input', () => {
    autoResize();
    const val = $('promptInput').value;
    if (val.startsWith('/') && !val.includes(' ')) renderSlashMenu(val);
    else $('slashMenu').classList.add('hidden');
  });

  $('promptInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closePopovers();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  $('sendBtn').addEventListener('click', handleSend);

  chrome.tabs.onActivated.addListener(refreshActiveTab);
  chrome.tabs.onUpdated.addListener((_id, changeInfo, tab) => {
    if (tab.active && (changeInfo.status === 'complete' || changeInfo.title)) refreshActiveTab();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.pendingContextAction?.newValue) checkPendingContextAction();
    if (area === 'local' && changes.externalSyncTrigger?.newValue?.conversationId) {
      const targetId = changes.externalSyncTrigger.newValue.conversationId;
      if (targetId && targetId !== state.activeConversationId) selectConversation(targetId);
    }
  });
}

async function init() {
  chrome.runtime.sendMessage({ type: 'WAKE_REVERSE_BRIDGE' }).catch(() => {});
  setGreeting();
  bindEvents();
  updateModeBadge();
  updateModelUI();
  updateSendReady();
  startHeartbeatTicker();
  await loadSettings();
  await refreshActiveTab();
  await checkPendingContextAction();
  const ok = await checkBridgeHealth();
  if (ok) {
    await loadConversations();
    await syncActiveConversation(true);
  }
  scheduleNextPoll();
}

init();
