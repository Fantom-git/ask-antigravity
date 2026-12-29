// Ask Antigravity v3.2 — Manifest V3 Service Worker (Side Panel + Reverse Tab Group Control)

const VALID_GROUP_COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);

let pollLoopRunning = false;

async function getBridgeConfig() {
  let defaults = { bridgeUrl: 'http://127.0.0.1:47391', token: '' };
  try {
    const resp = await fetch(chrome.runtime.getURL('defaults.json'));
    if (resp.ok) defaults = await resp.json();
  } catch {
    // ignore
  }
  const stored = await chrome.storage.local.get(['bridgeUrl', 'token', 'clientId', 'profileLabel']);
  let clientId = stored.clientId;
  if (!clientId) {
    clientId = crypto.randomUUID();
    await chrome.storage.local.set({ clientId });
  }
  return {
    bridgeUrl: (stored.bridgeUrl || defaults.bridgeUrl || 'http://127.0.0.1:47391').replace(/\/+$/, ''),
    token: stored.token || defaults.token || '',
    clientId,
    profileLabel: (stored.profileLabel || 'Default').trim() || 'Default',
  };
}

async function reportProfileFocus() {
  try {
    const cfg = await getBridgeConfig();
    if (!cfg.token) return;
    await fetch(`${cfg.bridgeUrl}/chrome/focus`, {
      method: 'POST',
      headers: {
        'X-Ask-Antigravity-Token': cfg.token,
        'X-Chrome-Client-Id': cfg.clientId,
        'X-Chrome-Profile': cfg.profileLabel,
      },
    });
  } catch {
    // ignore
  }
}

async function syncSidePanelConversation(conversationId) {
  if (!conversationId) return;
  await chrome.storage.local.set({
    lastConversationId: conversationId,
    externalSyncTrigger: { conversationId, ts: Date.now() },
  });
}

async function findOrCreateGroup(tabIds, windowId, title, color) {
  if (!Array.isArray(tabIds) || tabIds.length === 0) return null;
  let existingGroupId = null;

  if (title && chrome.tabGroups?.query) {
    try {
      const groups = await chrome.tabGroups.query({ windowId });
      const match = groups.find((g) => (g.title || '').toLowerCase() === String(title).toLowerCase());
      if (match) existingGroupId = match.id;
    } catch {
      // ignore
    }
  }

  let groupId;
  if (existingGroupId !== null) {
    groupId = await chrome.tabs.group({ groupId: existingGroupId, tabIds });
  } else {
    groupId = await chrome.tabs.group({ createProperties: { windowId }, tabIds });
  }

  const updateProps = {};
  if (title) updateProps.title = String(title).slice(0, 40);
  if (color && VALID_GROUP_COLORS.has(color)) updateProps.color = color;
  if (Object.keys(updateProps).length > 0 && chrome.tabGroups?.update) {
    await chrome.tabGroups.update(groupId, updateProps);
  }
  return groupId;
}

async function executeReverseCommand(cmd) {
  const action = cmd.action;

  if (action === 'list_tabs_and_groups') {
    const tabs = await chrome.tabs.query({});
    const groups = chrome.tabGroups?.query ? await chrome.tabGroups.query({}) : [];
    return {
      ok: true,
      groups: groups.map((g) => ({
        id: g.id,
        title: g.title || '',
        color: g.color,
        collapsed: g.collapsed,
        windowId: g.windowId,
      })),
      tabs: tabs.map((t) => ({
        id: t.id,
        windowId: t.windowId,
        index: t.index,
        title: t.title || '',
        url: t.url || '',
        active: t.active,
        groupId: t.groupId,
      })),
    };
  }

  if (action === 'sync_chat') {
    if (!cmd.conversationId) return { ok: false, error: 'Missing conversationId' };
    await syncSidePanelConversation(cmd.conversationId);
    return { ok: true, conversationId: cmd.conversationId };
  }

  if (action === 'open_in_group') {
    const url = cmd.url;
    if (!url || !/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'url must start with http:// or https://' };
    }

    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const targetWindow = windows.find((w) => w.focused) || windows[0];
    const windowId = targetWindow ? targetWindow.id : undefined;

    let tab = null;
    if (cmd.reuseExisting !== false) {
      const allTabs = await chrome.tabs.query(windowId ? { windowId } : {});
      tab = allTabs.find((t) => t.url === url || (cmd.matchPrefix && t.url && t.url.startsWith(cmd.matchPrefix)));
    }

    if (tab) {
      tab = await chrome.tabs.update(tab.id, { active: cmd.focus !== false });
    } else {
      tab = await chrome.tabs.create({
        url,
        windowId,
        active: cmd.focus !== false,
      });
    }

    if (cmd.focus !== false && tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }

    let groupId = tab.groupId;
    if (cmd.groupTitle || cmd.groupColor) {
      groupId = await findOrCreateGroup(
        [tab.id],
        tab.windowId,
        cmd.groupTitle || 'Antigravity',
        cmd.groupColor || 'blue'
      );
    }

    if (cmd.conversationId) {
      await syncSidePanelConversation(cmd.conversationId);
    }

    return {
      ok: true,
      tabId: tab.id,
      windowId: tab.windowId,
      groupId,
      url: tab.pendingUrl || tab.url || url,
      title: tab.title || '',
      conversationId: cmd.conversationId || '',
    };
  }

  if (action === 'group_tabs') {
    const allTabs = await chrome.tabs.query({});
    let matched = [];

    if (Array.isArray(cmd.tabIds) && cmd.tabIds.length > 0) {
      const idSet = new Set(cmd.tabIds.map(Number));
      matched = allTabs.filter((t) => idSet.has(t.id));
    } else if (Array.isArray(cmd.urlPatterns) && cmd.urlPatterns.length > 0) {
      const pats = cmd.urlPatterns.map((p) => String(p).toLowerCase());
      matched = allTabs.filter((t) => {
        const u = (t.url || '').toLowerCase();
        const title = (t.title || '').toLowerCase();
        return pats.some((p) => u.includes(p) || title.includes(p));
      });
    } else if (cmd.urlContains) {
      const needle = String(cmd.urlContains).toLowerCase();
      matched = allTabs.filter(
        (t) => (t.url || '').toLowerCase().includes(needle) || (t.title || '').toLowerCase().includes(needle)
      );
    }

    if (!matched.length) {
      return { ok: false, error: 'No matching tabs found to group' };
    }

    // Group per window
    const byWindow = new Map();
    for (const t of matched) {
      if (!byWindow.has(t.windowId)) byWindow.set(t.windowId, []);
      byWindow.get(t.windowId).push(t);
    }

    const grouped = [];
    for (const [winId, winTabs] of byWindow.entries()) {
      const groupId = await findOrCreateGroup(
        winTabs.map((t) => t.id),
        winId,
        cmd.groupTitle || 'Antigravity',
        cmd.groupColor || 'purple'
      );
      if (typeof cmd.collapsed === 'boolean' && chrome.tabGroups?.update) {
        await chrome.tabGroups.update(groupId, { collapsed: cmd.collapsed });
      }
      grouped.push({ windowId: winId, groupId, tabCount: winTabs.length, tabIds: winTabs.map((t) => t.id) });
    }

    if (cmd.focusFirst && matched[0]) {
      await chrome.tabs.update(matched[0].id, { active: true });
      await chrome.windows.update(matched[0].windowId, { focused: true }).catch(() => {});
    }

    if (cmd.conversationId) {
      await syncSidePanelConversation(cmd.conversationId);
    }

    return { ok: true, grouped, matchedCount: matched.length };
  }

  if (action === 'focus_tab') {
    let tab = null;
    if (cmd.tabId) {
      tab = await chrome.tabs.get(Number(cmd.tabId)).catch(() => null);
    } else if (cmd.urlContains) {
      const all = await chrome.tabs.query({});
      const needle = String(cmd.urlContains).toLowerCase();
      tab = all.find((t) => (t.url || '').toLowerCase().includes(needle) || (t.title || '').toLowerCase().includes(needle));
    }
    if (!tab) return { ok: false, error: 'Tab not found' };
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    if (cmd.conversationId) await syncSidePanelConversation(cmd.conversationId);
    return { ok: true, tabId: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title };
  }

  if (action === 'ungroup_tabs') {
    let tabIds = Array.isArray(cmd.tabIds) ? cmd.tabIds.map(Number) : [];
    if (!tabIds.length && cmd.groupTitle) {
      const groups = await chrome.tabGroups.query({});
      const match = groups.find((g) => (g.title || '').toLowerCase() === String(cmd.groupTitle).toLowerCase());
      if (match) {
        const tabs = await chrome.tabs.query({ groupId: match.id });
        tabIds = tabs.map((t) => t.id);
      }
    }
    if (!tabIds.length) return { ok: false, error: 'No matching tabs to ungroup' };
    await chrome.tabs.ungroup(tabIds);
    return { ok: true, ungroupedCount: tabIds.length };
  }

  return { ok: false, error: `Unknown action: ${action}` };
}

async function startReversePollLoop() {
  if (pollLoopRunning) return;
  pollLoopRunning = true;

  try {
    while (pollLoopRunning) {
      const cfg = await getBridgeConfig();
      if (!cfg.token) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      let commands = [];
      try {
        const resp = await fetch(`${cfg.bridgeUrl}/chrome/next?timeout=20000`, {
          headers: {
            'X-Ask-Antigravity-Token': cfg.token,
            'X-Chrome-Client-Id': cfg.clientId,
            'X-Chrome-Profile': cfg.profileLabel,
          },
        });
        if (!resp.ok) {
          await new Promise((r) => setTimeout(r, 4000));
          continue;
        }
        const data = await resp.json();
        commands = Array.isArray(data.commands) ? data.commands : [];
      } catch {
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }

      for (const cmd of commands) {
        let result;
        try {
          result = await executeReverseCommand(cmd);
        } catch (err) {
          result = { ok: false, error: err?.message || String(err) };
        }
        try {
          await fetch(`${cfg.bridgeUrl}/chrome/result/${encodeURIComponent(cmd.id)}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Ask-Antigravity-Token': cfg.token,
              'X-Chrome-Client-Id': cfg.clientId,
              'X-Chrome-Profile': cfg.profileLabel,
            },
            body: JSON.stringify(result),
          });
        } catch {
          // ignore
        }
      }
    }
  } finally {
    pollLoopRunning = false;
  }
}

function ensureKeepAliveAlarm() {
  if (chrome.alarms?.create) {
    chrome.alarms.create('ask-antigravity-keepalive', { periodInMinutes: 0.5 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'ask-ag-selection',
      title: 'Ask Antigravity about selection',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'ask-ag-debug-extract',
      title: 'Ask Antigravity: Debug & Dump Page Data',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'ask-ag-explore',
      title: 'Ask Antigravity: Two-Way Explore & Summarize',
      contexts: ['page'],
    });
  });

  ensureKeepAliveAlarm();
  startReversePollLoop();
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepAliveAlarm();
  startReversePollLoop();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'ask-antigravity-keepalive') {
    startReversePollLoop();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'WAKE_REVERSE_BRIDGE') {
    reportProfileFocus();
    startReversePollLoop();
    sendResponse({ ok: true });
  }
});

chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId && winId !== chrome.windows.WINDOW_ID_NONE) {
    reportProfileFocus();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.windowId) return;

  const pending = {
    actionId: info.menuItemId,
    selectionText: info.selectionText || '',
    tabId: tab.id,
    tabUrl: tab.url || '',
    tabTitle: tab.title || '',
    ts: Date.now(),
  };

  await chrome.storage.session.set({ pendingContextAction: pending });

  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (err) {
    console.warn('[Ask Antigravity] Failed to open side panel:', err);
  }
});

// Start immediately whenever service worker boots
ensureKeepAliveAlarm();
startReversePollLoop();
