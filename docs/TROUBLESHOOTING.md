# Troubleshooting & Multi-Profile Guide

Run the built-in environment doctor anytime to pinpoint setup issues in 2 seconds:

```bash
node install.mjs --doctor
```

---

## 1. Red Status Dot (`Bridge Offline`) in Chrome Side Panel

When the bridge is offline, the Side Panel automatically displays a 3-step interactive setup card. Most common causes:

1. **Plugin not yet enabled in Antigravity:**
   - Open **Antigravity App → Plugins → Installed → Ask Antigravity (Chrome Bridge)** and toggle it **On**.
   - Newly created local plugins with sidecar permissions start **disabled** until you explicitly approve them.
   - If *Ask Antigravity* doesn't show up in **Plugins → Installed** right after running `node install.mjs`, refresh the Plugins view or restart the Antigravity desktop app once.
2. **Wrong port or custom port:**
   - Verify the bridge URL in Chrome Side Panel **Settings (`⋮` → General)** matches `port` in `sidecar/config.json` (default: `http://127.0.0.1:47391`).
3. **Antigravity App is closed:**
   - The bridge runs as a managed Antigravity sidecar, so Antigravity must be open for the bridge to listen on `127.0.0.1`.

---

## 2. `Auth token mismatch` (HTTP 401)

This happens if you re-ran `node install.mjs` with a fresh token or edited `sidecar/config.json` after loading the Chrome extension:

1. Open `chrome://extensions` and click the **Reload (`↻`)** icon on **Ask Antigravity**.
2. In Chrome Side Panel **Settings (`⋮` → General)**, click **Reset** (which reloads the matching token from `extension/defaults.json`), then click **Save & Connect**.

---

## 3. `Could not find DevToolsActivePort` (Tier 2 Debugging Mode)

> **Good to know:** You do **not** need `chrome-devtools-mcp` for Tier 1 Core Mode (Side Panel chat, live thinking/step sync, Page Text, Screenshots, Selective Tab Picker, Custom `/Commands`, and Reverse Tab Groups all work without it!).

If you want Tier 2 live DOM/network dumping via `chrome-devtools-mcp`:

1. Make sure you are running **Google Chrome 144+**.
2. Open a tab to `chrome://inspect/#remote-debugging` (or click **⋮ → General → Debugging** inside the Side Panel).
3. Turn on **Allow remote debugging for this browser instance**.
4. On the very first tool call from Antigravity, click **Allow** on Chrome's native permission banner.
5. **Using Chrome < 144, Brave, Edge, or Chrome Canary?**
   - **Chrome Canary / Beta / Dev:** Add `"--channel=canary"` (or `beta` / `dev`) to `chrome-devtools` args in `~/.gemini/config/mcp_config.json`.
   - **Older Chrome / Brave / Edge:** Launch the browser with `--remote-debugging-port=9222` and replace `--autoConnect` with `"--browserUrl", "http://127.0.0.1:9222"` in `mcp_config.json`.

---

## 4. Multiple Chrome Profiles (Work + Personal)

Chrome installs unpacked extensions **per profile**. If you load Ask Antigravity in multiple profiles:

1. Load `ask-antigravity/extension/` in each Chrome profile you want to use.
2. Open the Side Panel in each profile → **`⋮` → General → Chrome Profile Label** and give each a clear label (e.g., `Work`, `Personal`, `Research`).
3. **Automatic routing:** Reverse commands from Antigravity (`open_in_group`, `group_tabs`, `sync_chat`) automatically route to whichever Chrome profile you **most recently focused**!
4. **Explicit targeting:** You can also tell Antigravity *"Open this in my Work Chrome profile"* — Antigravity passes `--profile="Work"` to `chrome-ctl.mjs` (or checks connected profiles via `--action=list_profiles`).

---

## 5. Port Conflict (`EADDRINUSE` on `47391`)

If another local service is already using port `47391`:

```bash
node install.mjs --port=47392
```

Then reload the Chrome extension (`chrome://extensions` → `↻`) and toggle **Ask Antigravity** Off → On in Antigravity Plugins.

---

## 6. Updating After `git pull`

```bash
git pull
node install.mjs
```

- Existing local auth token & display name are preserved automatically.
- Reload the Chrome extension (`chrome://extensions` → `↻`).
- Toggle **Ask Antigravity** Off → On once in Antigravity Plugins (or restart Antigravity) to pick up any `server.mjs` changes.
