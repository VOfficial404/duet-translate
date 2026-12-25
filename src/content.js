/* Content entry point. The manifest loads the shared helpers and feature modules first. */
(() => {
  if (window !== window.top || window.__duetTranslate) return;
  window.__duetTranslate = true;
  const host = location.hostname;
  let settings = DUET.createDefaults();
  let ui, customStyle;
  let decision = 0;
  let waitingForConfig = false;
  const getSettings = () => settings;
  const toast = (...args) => ui?.toast(...args);
  const page = DuetPage.create({ getSettings, toast, update: () => ui?.update() });
  const interactive = DuetTasks.interactive(getSettings);
  function startPage() {
    const problem = DUET.engineProblem(settings);
    waitingForConfig = !!problem;
    if (problem) {
      toast(`${DUET.ENGINES[settings.engine].name} ${problem}`, 'error', {
        label: '打开设置', run: () => DuetAPI.runtime.sendMessage({ type: 'openOptions' }),
      });
      return;
    }
    page.start();
  }
  function stopPage() {
    decision++;
    waitingForConfig = false;
    page.stop();
  }
  function togglePage() {
    if (page.isActive()) stopPage();
    else { decision++; startPage(); }
  }

  function applyLook() {
    const root = document.documentElement;
    root.setAttribute('data-duet-style', settings.style);
    root.style.setProperty('--duet-color', settings.color);
    if (!settings.customCss) { customStyle?.remove(); return; }
    customStyle ??= Object.assign(document.createElement('style'), { id: 'duet-translate-custom' });
    customStyle.textContent = settings.customCss;
    if (!customStyle.isConnected) (document.head || root).appendChild(customStyle);
  }

  function installHover() {
    let target = null, armed = false;
    addEventListener('mousemove', e => { target = e.target; }, { capture: true, passive: true });
    addEventListener('keydown', e => {
      armed = settings.hoverKey !== 'off' && e.key === settings.hoverKey && !e.repeat && !e.isComposing;
    }, true);
    addEventListener('keyup', e => {
      if (armed && e.key === settings.hoverKey) page.hover(target);
      armed = false;
    }, true);
    for (const type of ['mousedown', 'wheel', 'blur']) {
      addEventListener(type, () => { armed = false; }, { capture: true, passive: true });
    }
  }

  async function automatic() {
    const current = ++decision;
    const rule = DUET.siteRule(host, settings);
    if (rule === 'always') { startPage(); return; }
    if (rule !== 'default' || !settings.autoTranslate) return;
    const sample = (document.body?.innerText || '').slice(0, 3000);
    if (sample.length < 20) return;
    const same = await DuetLanguage.isInLanguage(sample, settings.targetLang);
    if (current === decision && !same) startPage();
  }

  function changeSettings(next) {
    const prev = settings;
    settings = next;
    const engineChanged = prev.engine !== next.engine || prev.targetLang !== next.targetLang ||
      prev.systemPrompt !== next.systemPrompt || JSON.stringify(prev.engines[prev.engine]) !== JSON.stringify(next.engines[next.engine]);
    const rule = DUET.siteRule(host, next);
    const ruleChanged = DUET.siteRule(host, prev) !== rule;
    if (prev.style !== next.style || prev.color !== next.color || prev.customCss !== next.customCss) applyLook();
    if (engineChanged || prev.inputTargetLang !== next.inputTargetLang || prev.selectionTranslate !== next.selectionTranslate) ui?.dismiss();
    if (engineChanged || prev.inputTargetLang !== next.inputTargetLang || prev.inputTranslate !== next.inputTranslate) interactive.cancelAll();
    const restart = engineChanged && (page.isActive() || waitingForConfig);
    if (engineChanged) {
      page.clearCache();
      stopPage();
    } else if (prev.displayMode !== next.displayMode) page.applyDisplayMode();
    if (ruleChanged && (rule === 'never' || rule === 'manual')) stopPage();
    else if (restart) startPage();
    else if (ruleChanged || prev.autoTranslate !== next.autoTranslate) automatic();
    ui?.update();
  }

  async function init() {
    settings = await DUET.loadSettings();
    applyLook();
    const ctx = { getSettings, toast, stats: page.stats, isActive: page.isActive, togglePage,
      translate: interactive.translate, cancel: interactive.cancel, isInLanguage: DuetLanguage.isInLanguage };
    ui = DuetUI.create(ctx);
    DuetInput.install(ctx);
    installHover();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) changeSettings(DUET.normalizeSettings(changes.settings.newValue));
    });
    automatic();
  }

  const ready = init();
  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (!['toggle', 'start', 'stop', 'getState', 'toggleDisplay', 'translateSelection', 'retryFailed', 'cacheCleared'].includes(msg?.type)) return false;
    ready.then(async () => {
      switch (msg.type) {
        case 'toggle': togglePage(); break;
        case 'start': decision++; startPage(); break;
        case 'stop': stopPage(); break;
        case 'cacheCleared': page.clearCache(); break;
        case 'toggleDisplay':
          await DUET.saveSettings({ displayMode: settings.displayMode === 'translation' ? 'bilingual' : 'translation' });
          break;
        case 'translateSelection': {
          const sel = getSelection();
          const rect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
          if (msg.text?.trim()) ui.showBubble(msg.text, rect);
          break;
        }
        case 'retryFailed': page.retryFailed(); break;
      }
      respond({ active: page.isActive(), displayMode: settings.displayMode, host, ...page.stats(), error: page.error() });
    }).catch(error => respond({ active: false, host, ...page.stats(), error: error.message }));
    return true;
  });
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    decision++;
    interactive.cancelAll();
    page.stop();
  });
})();
