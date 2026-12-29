<p align="center">
  <img src="assets/logo.svg" alt="Ask Antigravity Logo" width="96" height="96" />
</p>

<h1 align="center">Ask Antigravity</h1>

<p align="center">
  <strong>A minimalistic, two-way Chrome Side Panel &amp; Tab Group bridge for Google Antigravity.</strong><br/>
  Live-synced chats, real-time thinking &amp; tool steps, custom <code>/slash</code> commands, selective multi-tab/Tab-Group capture, and Chrome DevTools debugging for zero-token large-data extraction.
</p>

<p align="center">
  <em>Unofficial open-source community companion for Google Antigravity · MIT License · Zero npm dependencies</em>
</p>

<p align="center">
  <img src="assets/demo_preview.gif" alt="Ask Antigravity Demo Preview" width="840" />
</p>

<p align="center">
  <a href="assets/ask_antigravity_intro.mp4">🎬 Watch the full 1080p launch video with voiceover (MP4)</a>
</p>

---

## Why Ask Antigravity?

Built-in browser AI sidebars are trapped inside a read-only browser tab. **Ask Antigravity** wires your real, already-logged-in Chrome browser directly into your local **Antigravity** workspace—unlocking local files, Python scripts, skills, Google Workspace tools, MCP servers, and Chrome DevTools Protocol debugging—while keeping a serene, ultra-minimalistic Side Panel UI.

| Capability | Built-in "Ask Gemini" in Chrome | Extension-Only MCP Bridges | **Ask Antigravity** |
| :--- | :---: | :---: | :---: |
| Push from Chrome Side Panel → New or Existing Agent Chat | Read-only sidebar | ❌ Agent-initiated only | ✅ **Yes (`Alt+A`, right-click, `/commands`)** |
| Live Bidirectional Chat &amp; Thinking / Tool Step Sync | Single sidebar | ❌ No | ✅ **Live thinking, checklist, heartbeat &amp; replies** |
| Large Data Debugging → Local Files (JSON / CSV / MD) | ❌ Token-limited | ⚠️ In-memory | ✅ **Via `chrome-devtools-mcp --autoConnect`** |
| Reverse Control: Agent → Color-Coded Chrome Tab Groups | ❌ No | ⚠️ Limited | ✅ **Yes (`open_in_group`, `group_tabs`, auto-sync)** |
| Custom `/Slash` Commands + Selective Multi-Tab / Group Picker | ❌ No | ❌ No | ✅ **Yes (built-in + JSON export/import)** |
| Dependencies &amp; Cloud Relay | Google Cloud | Node packages | ✅ **100% Localhost (`127.0.0.1`), 0 npm deps** |

---

## Features

- **Minimalistic, Chat-First Side Panel (`Alt+A`):**
  - Clean dark UI with ambient glow, auto-detected user greeting (from Settings, `git user.name`, or OS profile), and tab-aware one-click starter pills.
  - Full **Markdown rendering** including scrollable **GFM tables**, syntax-framed code blocks with **Copy** buttons, reply **Copy** button, and clickable workspace file pills.
- **Docked Live Thinking &amp; Step Timeline:**
  - Never wonder if a 5-minute debugging run froze. Streams live focus, thinking excerpts, checklists, recent tool steps with timestamps, and a 1-second heartbeat ticker (turns amber if Antigravity pauses for an approval prompt).
- **Direct Command Controls &amp; Custom `/Slash` Commands:**
  - Toggle `Debug & dump large data`, `Summarize to file`, `Two-way live explore`, `Apply to automation`, or `Read-only Q&A` right from Chrome.
  - Create, edit, export, and import your own custom `/commands` directly inside Settings (`⋮ → / Commands`).
- **Selective Multi-Tab &amp; Chrome Tab-Group Picker:**
  - Click `+` (or the sharing header) to hand-pick specific open tabs—or click a color-coded Chrome Tab Group chip to attach an entire group at once.
- **Reverse Control (Antigravity → Chrome):**
  - Ask Antigravity in desktop chat: *"Put my research tabs into a purple Tab Group called `Literature` and open Ask Antigravity synced to this chat."*
  - Antigravity organizes your Chrome Tab Groups natively via `chrome.tabGroups`, pops open the Side Panel synced to that exact conversation, and immediately works on the live tab via `chrome-devtools-mcp`.

---

## Architecture

```mermaid
flowchart LR
    C["Chrome MV3 Extension<br/>(Side Panel + Background Worker)"]
    B["Antigravity Plugin Sidecar<br/>(127.0.0.1:47391 · Bearer Token)"]
    A["Google Antigravity App<br/>(ConversationService + agentapi + Transcripts)"]
    D["chrome-devtools-mcp<br/>(--autoConnect · Live CDP)"]

    C -- "POST /ask (prompt, controls, tabs, screenshot)" --> B
    B -- "CreateConversation / send-message" --> A
    A -- "Live transcript + thinking steps" --> B
    B -- "GET /conversation/:id/messages" --> C
    A -- "POST /chrome/command (open_in_group, group_tabs)" --> B
    B -- "Long-poll /chrome/next" --> C
    A <-- "Live DOM, Network & filePath dumps" --> D
    D <-- "Real logged-in Chrome tabs" --> C
```

---

## 2-Minute Quickstart (Two Progressive Tiers)

**Ask Antigravity** works immediately in **Tier 1 (Core Mode)** with zero Chrome flags or extra MCP servers — and seamlessly unlocks **Tier 2 (Live Debugging Mode)** whenever you want Chrome DevTools large-data dumping & two-way DOM control.

### Prerequisites
- **Google Antigravity** Desktop App ([antigravity.google](https://antigravity.google))
- **Node.js 18+** (uses built-in modules only — zero `npm install`!)
- **Google Chrome** *(any modern version for Tier 1; Chrome 144+ for Tier 2 `--autoConnect`)*

---

### Tier 1 — Core Mode (60 Seconds, Zero Chrome Flags)
Includes: Side Panel chat, live thinking &amp; step timeline, Markdown tables + Copy buttons, custom `/slash` commands, Page Text + Screenshot + Selective Multi-Tab / Tab-Group capture, and Reverse Chrome Tab Groups.

1. **Clone &amp; run the zero-dependency installer:**
   ```bash
   git clone https://github.com/Fantom-git/ask-antigravity.git
   cd ask-antigravity
   node install.mjs
   ```
   *(Optional flags: `--workspace="/path/to/workspace"`, `--name="Alex"`, `--port=47391`, `--doctor`)*

2. **Enable the plugin in Antigravity:**
   - Open **Antigravity App → Plugins → Installed → Ask Antigravity (Chrome Bridge)** and toggle it **On**.
   - *(New sidecar plugins start disabled until approved; refresh Plugins or restart Antigravity once if it hasn't appeared yet.)*

3. **Load the extension in Chrome:**
   - Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `ask-antigravity/extension/`.
   - Press **`Alt+A`** — the built-in onboarding card automatically detects your bridge and turns the top-right dot **green**!

---

### Tier 2 — Optional: Unlock Live Debugging &amp; Two-Way DOM Control
Adds: Zero-token large XHR/JSON network dumping (`responseFilePath`), live JS extraction (`evaluate_script` → file), and autonomous two-way scrolling/clicking on your logged-in tabs via official `chrome-devtools-mcp`.

1. **Auto-configure `chrome-devtools-mcp` (backs up your existing `mcp_config.json`):**
   ```bash
   node install.mjs --setup-mcp
   ```
2. **Enable Chrome Remote Debugging (Chrome 144+):**
   - Open `chrome://inspect/#remote-debugging` (or click **`⋮ → General → Debugging`** in the Side Panel) and check **Allow remote debugging**.
   - Refresh MCP Servers in Antigravity; click **Allow** on Chrome's one-time banner on the first tool call.

> **Using multiple Chrome profiles (Work + Personal)?** Set a **Chrome Profile Label** in Side Panel **`⋮ → General`** on each profile — reverse commands automatically route to your most recently focused profile (or target one explicitly with `--profile="Work"`).

> **Need help?** Run `node install.mjs --doctor` or see **[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)** for Windows, macOS, Linux, Chrome Canary/Brave/Edge, and multi-profile guides.

---

## Security &amp; Privacy Model

- **Localhost only:** The sidecar binds strictly to `127.0.0.1` — never exposed to LAN or internet.
- **256-bit Bearer Token:** Every request requires `X-Ask-Antigravity-Token` generated locally during installation.
- **Strict Origin Lock:** Rejects all web page origins (`http://`, `https://`) with `403 Forbidden`; only `chrome-extension://` and authenticated local CLI calls are accepted.
- **Git-Safe Secrets:** `sidecar/config.json`, `extension/defaults.json`, `sidecar/history.json`, and `inbox/` are strictly excluded via `.gitignore`.

---

## License

[MIT](LICENSE) — built for the Google Antigravity community.
