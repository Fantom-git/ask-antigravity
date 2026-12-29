#!/usr/bin/env node
// Reverse Chrome control helper for Antigravity -> Ask Antigravity Chrome extension
// Supports clean CLI flags (PowerShell-safe!) OR JSON via stdin/argv.
// Examples:
//   node chrome-ctl.mjs --action=list_tabs_and_groups
//   node chrome-ctl.mjs --action=open_in_group --url=https://www.osmosis.org --group-title="Osmosis" --group-color=purple
//   node chrome-ctl.mjs --action=group_tabs --url-contains=osmosis.org --group-title="Osmosis Study" --group-color=blue --focus-first

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));

function parseArgs(argv) {
  const payload = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    let key, val;
    if (eq !== -1) {
      key = a.slice(2, eq);
      val = a.slice(eq + 1);
    } else {
      key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        val = next;
        i++;
      } else {
        val = true;
      }
    }
    // camelCase key
    const camel = key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (val === 'true') val = true;
    else if (val === 'false') val = false;
    else if (camel === 'tabIds' && typeof val === 'string') {
      val = val.split(',').map((n) => Number(n.trim())).filter(Boolean);
    } else if (camel === 'urlPatterns' && typeof val === 'string') {
      val = val.split(',').map((s) => s.trim()).filter(Boolean);
    }
    payload[camel] = val;
  }
  return payload;
}

let payload = {};
const args = process.argv.slice(2);
if (args.length > 0 && args[0].startsWith('--')) {
  payload = parseArgs(args);
} else if (args.length > 0) {
  payload = JSON.parse(args[0]);
} else if (!process.stdin.isTTY) {
  const stdinText = fs.readFileSync(0, 'utf8').trim();
  if (stdinText) payload = JSON.parse(stdinText);
}

if (!payload.action) {
  console.error('Usage: node chrome-ctl.mjs --action=list_tabs_and_groups');
  process.exit(1);
}

if (payload.action === 'list_profiles') {
  const resp = await fetch(`http://127.0.0.1:${cfg.port || 47391}/chrome/profiles`, {
    headers: { 'X-Ask-Antigravity-Token': cfg.token },
  });
  console.log(await resp.text());
  process.exit(resp.ok ? 0 : 1);
}

if (!payload.conversationId && process.env.ANTIGRAVITY_CONVERSATION_ID) {
  payload.conversationId = process.env.ANTIGRAVITY_CONVERSATION_ID;
}

const resp = await fetch(`http://127.0.0.1:${cfg.port || 47391}/chrome/command`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Ask-Antigravity-Token': cfg.token,
  },
  body: JSON.stringify(payload),
});

const text = await resp.text();
console.log(text);
if (!resp.ok) process.exit(1);
