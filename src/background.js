/* Firefox loads these classic scripts in order before this entry point. */
if (typeof importScripts === 'function') {
  importScripts('defaults.js', 'background/network.js', 'background/batch.js',
    'background/engines.js', 'background/cache.js', 'background/scheduler.js');
}

let settingsPromise = null;
function getSettings() {
  return (settingsPromise ??= DUET.loadSettings().catch((error) => {
    settingsPromise = null;
    throw error;
  }));
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) settingsPromise = null;
});

async function translationSettings(msg, sender) {
  if (msg.testSettings === undefined) return getSettings();
  if (!sender.url?.startsWith(chrome.runtime.getURL('/')) ||
      (sender.id && sender.id !== chrome.runtime.id)) throw new Error('仅扩展页面可以测试配置');
  const settings = DUET.normalizeSettings(msg.testSettings);
  const saved = await getSettings();
  for (const id of ['openai', 'claude', 'gemini']) {
    DUET_BG.checkKey(saved.engines[id], settings.engines[id]);
  }
  return settings;
}

// Serialize the credential check with the write it protects.
let pendingWrite = Promise.resolve();
function writeSettings(msg, sender) {
  const write = pendingWrite.then(async () => {
    const engines = (msg.type === 'saveSettings' ? msg.patch : msg.settings)?.engines;
    if (engines) {
      const saved = await getSettings();
      for (const id of ['openai', 'claude', 'gemini']) {
        DUET_BG.checkKey(saved.engines[id], engines[id]);
        for (const [baseUrl, pair] of Object.entries(engines[id]?.profiles || {})) {
          DUET_BG.checkKey(saved.engines[id], { baseUrl, apiKey: pair.apiKey });
        }
      }
    }
    return DUET.handleSettingsMessage(msg, sender);
  }).finally(() => { settingsPromise = null; });
  pendingWrite = write.catch(() => {});
  return write;
}

async function clearCache() {
  await DUET_BG.cache.clear();
  const tabs = await DuetAPI.tabs.query({});
  await Promise.allSettled(tabs.filter((tab) => tab.id != null).map((tab) =>
    DuetAPI.tabs.sendMessage(tab.id, { type: 'cacheCleared' })));
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (p) => {
    Promise.resolve(p).then((data) => sendResponse({ ok: true, data }),
      (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  };
  switch (msg?.type) {
    case 'translate': return reply(DUET_BG.schedule(msg, sender, () => translationSettings(msg, sender)));
    case 'cancelTranslation': return reply(DUET_BG.cancel(sender, msg.sessionId));
    case 'clearCache': return reply(clearCache());
    case 'saveSettings':
    case 'replaceSettings':
    case 'resetSettings': return reply(writeSettings(msg, sender));
    case 'openOptions': return reply(DuetAPI.runtime.openOptionsPage());
  }
  return false;
});

function sendToTab(tabId, message) {
  DuetAPI.tabs.sendMessage(tabId, message).catch(() => {});
}

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'duet-page', title: '翻译此页面 / 显示原文', contexts: ['page', 'frame', 'link', 'image'] });
    chrome.contextMenus.create({ id: 'duet-selection', title: '翻译“%s”', contexts: ['selection'] });
  });
}
chrome.runtime.onInstalled.addListener(setupMenus);
chrome.runtime.onStartup?.addListener(setupMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'duet-page') sendToTab(tab.id, { type: 'toggle' });
  if (info.menuItemId === 'duet-selection') sendToTab(tab.id, { type: 'translateSelection', text: info.selectionText });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab ??= (await DuetAPI.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id) return;
  if (command === 'toggle-page') sendToTab(tab.id, { type: 'toggle' });
  if (command === 'toggle-display') sendToTab(tab.id, { type: 'toggleDisplay' });
});
