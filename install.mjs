#!/usr/bin/env node
/**
 * Ask Antigravity — Zero-Dependency Cross-Platform Installer & Preflight Doctor
 * Works on Windows, macOS, and Linux (Node.js 18+).
 *
 * Usage:
 *   node install.mjs [options]
 *
 * Options:
 *   --doctor              Run read-only environment & health checks without modifying files
 *   --setup-mcp           Also configure chrome-devtools-mcp (--autoConnect) in ~/.gemini/config/mcp_config.json
 *   --workspace=<dir>     Workspace directory for Antigravity outputs (default: parent folder of repo)
 *   --name=<name>         Optional greeting display name (auto-detected from Git / OS if omitted)
 *   --port=<port>         Local bridge port (default: 47391)
 *   --force               Proceed even if Antigravity config directory is not detected yet
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq !== -1) out[a.slice(2, eq)] = a.slice(eq + 1);
    else out[a.slice(2)] = true;
  }
  return out;
}

function detectChromeVersion() {
  try {
    if (process.platform === 'win32') {
      const candidates = [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ].filter((p) => p && fs.existsSync(p));
      if (!candidates.length) return { found: false, version: '', major: 0, path: '' };
      const exe = candidates[0];
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`],
        { encoding: 'utf8', timeout: 5000 }
      ).trim();
      const major = parseInt(out.split('.')[0], 10) || 0;
      return { found: true, version: out, major, path: exe };
    }
    if (process.platform === 'darwin') {
      const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      if (!fs.existsSync(chromeBin)) return { found: false, version: '', major: 0, path: '' };
      const out = execFileSync(chromeBin, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
      const m = out.match(/(\d+)\.[\d.]+/);
      return { found: true, version: m ? m[0] : out, major: m ? parseInt(m[1], 10) : 0, path: chromeBin };
    }
    for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      try {
        const out = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 4000 }).trim();
        const m = out.match(/(\d+)\.[\d.]+/);
        return { found: true, version: m ? m[0] : out, major: m ? parseInt(m[1], 10) : 0, path: bin };
      } catch {
        // try next
      }
    }
  } catch {
    // ignore detection error
  }
  return { found: false, version: '', major: 0, path: '' };
}

function checkPortStatus(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      resolve(err.code === 'EADDRINUSE' ? 'in-use' : 'error');
    });
    srv.once('listening', () => {
      srv.close(() => resolve('free'));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function probeBridgeHealth(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.service === 'ask-antigravity-bridge' ? data : null;
  } catch {
    return null;
  }
}

async function runDoctor({ port, workspaceDir }) {
  const nodeMajor = parseInt(process.versions.node.split('.')[0], 10) || 0;
  const geminiConfigDir = path.join(os.homedir(), '.gemini', 'config');
  const agyInstalled = fs.existsSync(geminiConfigDir);
  const pluginRoot = path.join(geminiConfigDir, 'plugins', 'ask-antigravity');
  const pluginInstalled = fs.existsSync(path.join(pluginRoot, 'plugin.json'));
  const mcpConfigPath = path.join(geminiConfigDir, 'mcp_config.json');
  let mcpConfigured = false;
  if (fs.existsSync(mcpConfigPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
      mcpConfigured = Boolean(parsed?.mcpServers?.['chrome-devtools'] && parsed.mcpServers['chrome-devtools'].disabled !== true);
    } catch {
      // ignore
    }
  }

  const chrome = detectChromeVersion();
  const portState = await checkPortStatus(port);
  const bridgeHealth = portState === 'in-use' ? await probeBridgeHealth(port) : null;

  console.log('\n=== Ask Antigravity — Environment Doctor ===\n');
  console.log(`  [${nodeMajor >= 18 ? 'OK' : 'FAIL'}] Node.js: v${process.versions.node} ${nodeMajor >= 18 ? '(>= 18 required)' : '(upgrade to Node 18+)'}`);
  console.log(`  [${agyInstalled ? 'OK' : 'WARN'}] Antigravity config (~/.gemini/config): ${agyInstalled ? 'Found' : 'Not found — install Google Antigravity from https://antigravity.google'}`);
  if (chrome.found) {
    const cNote = chrome.major >= 144
      ? 'supports --autoConnect live debugging'
      : 'Core Mode works; Chrome 144+ recommended for --autoConnect (or use --browserUrl)';
    console.log(`  [${chrome.major >= 144 ? 'OK' : 'WARN'}] Google Chrome: v${chrome.version} (${cNote})`);
  } else {
    console.log('  [WARN] Google Chrome: Not auto-detected (if using Brave/Edge/Chrome Canary, load extension manually & see docs/TROUBLESHOOTING.md)');
  }

  if (bridgeHealth) {
    const profs = (bridgeHealth.connectedProfiles || []).map((p) => p.profile).join(', ') || 'none yet';
    console.log(`  [OK] Local Bridge (127.0.0.1:${port}): Running v${bridgeHealth.version} (connected profiles: ${profs})`);
  } else if (portState === 'free') {
    console.log(`  [OK] Port ${port}: Available (bridge not running yet — enable plugin in Antigravity)`);
  } else {
    console.log(`  [WARN] Port ${port}: Occupied by another process — install with --port=${port + 1}`);
  }

  console.log(`  [${pluginInstalled ? 'OK' : 'INFO'}] Antigravity Plugin: ${pluginInstalled ? `Installed at ${pluginRoot}` : 'Not installed yet (run node install.mjs)'}`);
  console.log(`  [${mcpConfigured ? 'OK' : 'INFO'}] Tier 2 Debugging MCP (chrome-devtools): ${mcpConfigured ? 'Configured in mcp_config.json' : 'Optional — run node install.mjs --setup-mcp to enable'}`);
  console.log(`  [INFO] Workspace: ${workspaceDir}\n`);

  return { nodeMajor, agyInstalled, chrome, portState, bridgeHealth, mcpConfigured };
}

function setupChromeDevtoolsMcp(workspaceDir) {
  const geminiConfigDir = path.join(os.homedir(), '.gemini', 'config');
  const mcpPath = path.join(geminiConfigDir, 'mcp_config.json');
  fs.mkdirSync(geminiConfigDir, { recursive: true });

  let cfg = { mcpServers: {} };
  if (fs.existsSync(mcpPath)) {
    const raw = fs.readFileSync(mcpPath, 'utf8');
    fs.writeFileSync(mcpPath + '.bak', raw, 'utf8');
    cfg = JSON.parse(raw);
    if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};
  }

  let npxCmd = 'npx';
  if (process.platform === 'win32') {
    const winNpx = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'npx.cmd');
    npxCmd = fs.existsSync(winNpx) ? winNpx : 'npx.cmd';
  }

  cfg.mcpServers['chrome-devtools'] = {
    command: npxCmd,
    args: [
      '-y',
      'chrome-devtools-mcp@latest',
      '--autoConnect',
      '--workspace',
      workspaceDir,
      '--categoryExtensions',
      '--maxNavigationSaved=10',
    ],
    disabled: false,
  };

  fs.writeFileSync(mcpPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  console.log(`  • Configured chrome-devtools MCP in ${mcpPath} (backup saved to mcp_config.json.bak)`);
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const port = Number(args.port || 47391);
  const workspaceDir = path.resolve(args.workspace || path.dirname(__dirname));

  const diag = await runDoctor({ port, workspaceDir });

  if (args.doctor) {
    process.exit(diag.nodeMajor >= 18 ? 0 : 1);
  }

  if (diag.nodeMajor < 18) {
    console.error('❌ Node.js 18 or higher is required. Please upgrade Node.js and re-run.');
    process.exit(1);
  }

  if (!diag.agyInstalled && !args.force) {
    console.error('❌ Google Antigravity config (~/.gemini/config) was not found.');
    console.error('   1. Install Google Antigravity from https://antigravity.google and launch it once.');
    console.error('   2. Re-run `node install.mjs` (or pass `--force` to install anyway).');
    process.exit(1);
  }

  if (diag.portState === 'in-use' && !diag.bridgeHealth) {
    console.error(`❌ Port ${port} is already used by another app. Re-run with --port=${port + 1}`);
    process.exit(1);
  }

  const inboxDir = path.join(__dirname, 'inbox');
  const outputDir = path.join(workspaceDir, 'research_and_qa');
  const sidecarServerPath = path.join(__dirname, 'sidecar', 'server.mjs');
  const chromeCtlPath = path.join(__dirname, 'sidecar', 'chrome-ctl.mjs');
  const sidecarConfigPath = path.join(__dirname, 'sidecar', 'config.json');
  const extDefaultsPath = path.join(__dirname, 'extension', 'defaults.json');

  // Preserve existing local token & displayName on reinstall/upgrade
  let token = '';
  let existingDisplayName = '';
  if (fs.existsSync(sidecarConfigPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(sidecarConfigPath, 'utf8'));
      if (prev.token && !prev.token.startsWith('REPLACE_')) token = prev.token;
      if (prev.displayName) existingDisplayName = prev.displayName;
    } catch {
      // ignore
    }
  }
  if (!token) token = crypto.randomBytes(24).toString('hex');
  const displayName = typeof args.name === 'string' ? args.name.trim() : existingDisplayName;

  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });

  // 1. Write local sidecar/config.json & extension/defaults.json (gitignored)
  fs.writeFileSync(
    sidecarConfigPath,
    JSON.stringify({ port, displayName, token, workspaceDir, inboxDir, outputDir }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    extDefaultsPath,
    JSON.stringify({ bridgeUrl: `http://127.0.0.1:${port}`, token }, null, 2) + '\n',
    'utf8'
  );

  // 2. Install Antigravity global plugin bundle
  const pluginRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ask-antigravity');
  const pluginAssets = path.join(pluginRoot, 'assets');
  const pluginSidecarDir = path.join(pluginRoot, 'sidecars', 'bridge');
  const pluginSkillDir = path.join(pluginRoot, 'skills', 'ask-antigravity');

  fs.mkdirSync(pluginAssets, { recursive: true });
  fs.mkdirSync(pluginSidecarDir, { recursive: true });
  fs.mkdirSync(pluginSkillDir, { recursive: true });

  fs.copyFileSync(path.join(__dirname, 'extension', 'icons', 'logo.svg'), path.join(pluginAssets, 'logo.svg'));

  const pluginJson = {
    name: 'ask-antigravity',
    displayName: 'Ask Antigravity (Chrome Bridge)',
    version: '3.4.0',
    logo: 'assets/logo.svg',
    description:
      'Two-way Chrome Side Panel & Tab Group bridge synced live with Antigravity conversations and optional Chrome DevTools MCP.',
    suggestedPrompts: [
      'Check Ask Antigravity bridge health and open Chrome tabs',
      'Group my open research tabs into a color-coded Chrome Tab Group and sync the Side Panel',
      'Inspect my active Chrome tab, dump structured data to a file, and summarize it',
    ],
  };
  fs.writeFileSync(path.join(pluginRoot, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\n', 'utf8');

  const workspaceUri = pathToFileURL(workspaceDir).href;
  const normalizedWorkspace = workspaceDir.replace(/\\/g, '/');

  const sidecarJson = {
    display_name: 'Ask Antigravity Bridge',
    description: `Localhost HTTP bridge (127.0.0.1:${port}) connecting the Ask Antigravity Chrome extension to Antigravity conversations and reverse Tab Group controls.`,
    command: 'node',
    args: [sidecarServerPath],
    restart_policy: 'always',
    agent_permissions: {
      workspace_uris: [workspaceUri],
      access_grants: [`read_file(${normalizedWorkspace})`, `write_file(${normalizedWorkspace})`],
    },
  };
  fs.writeFileSync(path.join(pluginSidecarDir, 'sidecar.json'), JSON.stringify(sidecarJson, null, 2) + '\n', 'utf8');

  const skillMd = `---
name: ask-antigravity
description: >-
  Two-way workflow between Antigravity and the Ask Antigravity Chrome Extension.
  Activates when: (1) a prompt begins with [Ask Antigravity] or references an
  inbox brief under ask-antigravity/inbox/, OR (2) the user asks Antigravity to
  open a URL in Chrome with the Ask Antigravity Side Panel on, organize/group
  Chrome tabs into color-coded Tab Groups, or sync the Side Panel to the current
  conversation.
---

# Ask Antigravity — Two-Way Chrome Bridge Workflow

## Direction A: Chrome → Antigravity (Incoming Handoff)

When a conversation starts with \`[Ask Antigravity]\` or references a \`brief.md\`
under \`${inboxDir}\`:

1. **Read the Handoff Brief First:** Call \`read_file\` on \`brief.md\` and any staged \`page.txt\`, \`tabs.json\`, or \`screenshot.*\` files listed in it.
2. **Tier 2 Live Debugging (if \`chrome-devtools\` MCP is connected):**
   - Call \`chrome-devtools\` \`list_pages\` and match the exact \`pageId\` by URL.
   - For large datasets, dump directly to \`${outputDir}\` via \`evaluate_script(..., filePath=...)\`, \`take_snapshot(..., filePath=...)\`, or \`get_network_request(..., responseFilePath=...)\`.
3. **Graceful Tier 1 Fallback (if \`chrome-devtools\` MCP is not installed or remote debugging is off):**
   - Do **not** fail! Complete the task cleanly from the staged \`page.txt\`, \`tabs.json\`, and \`screenshot.*\` files, and mention once at the end that enabling \`chrome://inspect/#remote-debugging\` unlocks live DOM/network inspection.
4. **Respect Toggled Controls:** \`debugDump\`, \`summarizeToFile\`, \`twoWayExplore\`, \`runAutomation\`, \`readOnlyQa\`.

## Direction B: Antigravity → Chrome (Reverse Launch, Multi-Profile & Tab Groups)

Run the helper CLI (automatically attaches \`ANTIGRAVITY_CONVERSATION_ID\`):

\`\`\`bash
node "${chromeCtlPath}" --action=list_profiles
node "${chromeCtlPath}" --action=list_tabs_and_groups
node "${chromeCtlPath}" --action=open_in_group --url="https://..." --group-title="Research" --group-color=blue
node "${chromeCtlPath}" --action=group_tabs --url-contains=example.com --group-title="Study" --group-color=purple --focus-first=true
node "${chromeCtlPath}" --action=sync_chat
\`\`\`

- **Multi-profile support:** By default commands route to the most recently focused Chrome profile. Pass \`--profile="Work"\` to target a specific labeled Chrome profile.
- **Colors:** \`blue\`, \`cyan\`, \`green\`, \`purple\`, \`pink\`, \`yellow\`, \`orange\`, \`red\`, \`grey\`.
- **Auto-opening the Side Panel:** If \`chrome-devtools\` MCP is active and \`Ask Antigravity\` is not already listed under \`Extension Pages\` in \`list_pages\`, find its ID via \`list_extensions\` and call \`trigger_extension_action\`.
`;
  fs.writeFileSync(path.join(pluginSkillDir, 'SKILL.md'), skillMd, 'utf8');

  if (args['setup-mcp']) {
    setupChromeDevtoolsMcp(workspaceDir);
  }

  console.log('\n✅ Ask Antigravity installed successfully!\n');
  console.log('  • Local config:      ', sidecarConfigPath);
  console.log('  • Extension defaults:', extDefaultsPath);
  console.log('  • Antigravity plugin:', pluginRoot);
  console.log('  • Workspace:         ', workspaceDir);

  console.log('\n=== Next Steps ===');
  console.log('  [Tier 1 — Core Mode (works immediately, no Chrome flags needed)]');
  console.log('    1. Antigravity App → Plugins → Installed → Enable "Ask Antigravity (Chrome Bridge)"');
  console.log('       (If it does not appear yet, refresh Plugins or restart Antigravity once.)');
  console.log('    2. Chrome → chrome://extensions → Turn on Developer Mode → Load unpacked:');
  console.log(`         ${path.join(__dirname, 'extension')}`);
  console.log('    3. Press Alt+A in Chrome — the status dot will turn green!');

  console.log('\n  [Tier 2 — Optional Live Debugging & Two-Way DOM Control]');
  if (!args['setup-mcp'] && !diag.mcpConfigured) {
    console.log('    4. Run: node install.mjs --setup-mcp');
  }
  if (diag.chrome.found && diag.chrome.major >= 144) {
    console.log('    5. Open chrome://inspect/#remote-debugging in Chrome and enable Remote Debugging.');
  } else {
    console.log('    5. Update Chrome to v144+ for --autoConnect (or launch Chrome with --remote-debugging-port=9222).');
  }
  console.log('\n  Tip: Run `node install.mjs --doctor` anytime to diagnose setup issues.\n');
}

main().catch((err) => {
  console.error('Install failed:', err);
  process.exit(1);
});
