const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = (name) => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture(settings) {
  const db = { settings, writes: 0, messages: [] };
  const local = {
    async get() { return { settings: structuredClone(db.settings) }; },
    async set(value) { await tick(); db.writes++; db.settings = structuredClone(value.settings); },
  };
  const chrome = { storage: { local }, runtime: { id: 'duet' } };
  const ctx = vm.createContext({ chrome, URL, performance });
  vm.runInContext(source('defaults.js'), ctx);
  const d = ctx.DUET;
  chrome.runtime.sendMessage = async (msg) => {
    db.messages.push(structuredClone(msg));
    try { return { ok: true, data: await d.handleSettingsMessage(msg, { id: 'duet' }) }; }
    catch (err) { return { ok: false, error: err.message }; }
  };
  return { d, db, ctx, chrome };
}

const engine = (data, id = 'openai') => ({ engines: { [id]: data } });

test('defaults, merge and normalized settings own every nested object', () => {
  const { d } = fixture();
  const stored = { alwaysSites: ['a.test'], ...engine({ model: 'custom' }) };
  for (const cfg of [d.createDefaults(), d.merge(d.DEFAULTS, stored), d.normalizeSettings(stored)]) {
    cfg.alwaysSites.push('other.test');
    cfg.engines.google.batchSize = 20;
    cfg.engines.openai.model = 'changed';
  }
  assert.equal(d.DEFAULTS.engines.google.batchSize, 1);
  assert.equal(d.DEFAULTS.alwaysSites.length, 0);
  assert.deepEqual(stored.alwaysSites, ['a.test']);
  assert.equal(stored.engines.openai.model, 'custom');
  assert.equal(d.LANGUAGES.length, 19);
  assert.equal(new Set(d.LANGUAGES.map(([code]) => d.SAMPLE[code])).size, 19);
  for (const [code] of d.LANGUAGES) assert.ok(d.SAMPLE[code]?.trim());
});

test('0.2.0 settings upgrade on read and reset removes inactive credentials too', async () => {
  const { d, db } = fixture();
  const old = d.createDefaults();
  for (const key of ['cacheSelection', 'cacheDays', 'cacheMaxMB', 'manualSites']) delete old[key];
  Object.assign(old.engines.openai, { apiKey: 'old-secret', model: 'saved', temperature: '0.25' });
  db.settings = old;
  const cfg = await d.loadSettings();
  assert.equal(db.writes, 0);
  assert.deepEqual([cfg.cacheSelection, cfg.cacheDays, cfg.cacheMaxMB], [false, 30, 50]);
  assert.equal(d.validateSettings(old).engines.openai.temperature, '0.25');
  await d.saveSettings(engine({ baseUrl: d.OPENAI_PRESETS[1].baseUrl }));
  await d.saveSettings(engine({ apiKey: 'new-secret' }));
  assert.match(JSON.stringify(db.settings), /old-secret/);
  await d.resetSettings();
  assert.deepEqual(db.settings, structuredClone(d.DEFAULTS));
  assert.doesNotMatch(JSON.stringify(db.settings), /secret/);
});

test('preset and manual switches isolate active credentials and models for every LLM', async () => {
  for (const id of ['openai', 'claude', 'gemini']) {
    const { d } = fixture();
    const save = async (data) => (await d.saveSettings(engine(data, id))).engines[id];
    const { baseUrl } = await save({ apiKey: 'key-a', model: 'model-a' });
    const target = id === 'openai' ? d.OPENAI_PRESETS[1].baseUrl : 'https://other.test/v1';
    const switched = await save({ baseUrl: target });
    assert.equal(switched.apiKey, '');
    assert.equal(switched.model, id === 'openai' ? 'deepseek-chat' : '');
    await assert.rejects(save({ apiKey: 'key-a' }));
    await assert.rejects(save({ expectedBaseUrl: baseUrl, apiKey: 'stale' }));
    await save({ apiKey: 'key-b', model: 'model-b' });
    assert.equal((await save({ baseUrl: target + '/other' })).apiKey, '');
    const a = await save({ baseUrl: baseUrl + '/' });
    assert.deepEqual([a.apiKey, a.model], ['key-a', 'model-a']);
    const b = await save({ baseUrl: target });
    assert.deepEqual([b.apiKey, b.model], ['key-b', 'model-b']);
  }
});

test('official presets require credentials, custom and loopback OpenAI endpoints allow no key', () => {
  const { d } = fixture();
  for (const { baseUrl, model } of d.OPENAI_PRESETS) {
    const problem = d.engineProblem(d.normalizeSettings(engine({ baseUrl, model })), 'openai');
    if (baseUrl.startsWith('https:')) assert.match(problem, /API Key/);
    else assert.equal(problem, '');
  }
  assert.equal(d.engineProblem(d.normalizeSettings(engine({ baseUrl: 'https://proxy.test', model: 'local' })), 'openai'), '');
  for (const baseUrl of ['', 'not-url', 'ftp://host', 'http://remote.test', 'https://u:p@host', 'https://host?q', 'https://host#x']) {
    assert.throws(() => d.applyPatch(d.DEFAULTS, engine({ baseUrl })));
    const cfg = d.normalizeSettings(engine({ baseUrl, apiKey: 'secret' }));
    assert.ok(d.engineProblem(cfg, 'openai'));
    assert.equal(cfg.engines.openai.apiKey, '');
  }
});

test('concurrent partial messages preserve other fields and the queue recovers from errors', async () => {
  const { d, db } = fixture();
  const pending = [d.saveSettings({ ballTop: 0 }), d.saveSettings({ style: 'blur' }),
    d.saveSettings(engine({ concurrency: 7 })), d.saveSettings(engine({ batchChars: 500 }))];
  await Promise.all(pending);
  assert.deepEqual(db.messages[0], { type: 'saveSettings', patch: { ballTop: 0 } });
  assert.equal(db.settings.ballTop, 0);
  assert.equal(db.settings.style, 'blur');
  assert.equal(db.settings.engines.openai.concurrency, 7);
  assert.equal(db.settings.engines.openai.batchChars, 500);
  await assert.rejects(d.saveSettings({ cacheSelection: true, style: 'oops' }));
  assert.equal(db.settings.cacheSelection, false);
  assert.equal((await d.saveSettings({ cacheSelection: true })).cacheSelection, true);
  assert.equal(db.writes, 5);
});

test('import validates all fields including inactive engines before writing', async () => {
  const { d, db } = fixture();
  const valid = d.createDefaults();
  await d.replaceSettings(valid);
  const previous = structuredClone(db.settings);
  for (const bad of [null, [], {}, { ...valid, engine: 'constructor' }, { ...valid, targetLang: 'bad' },
    { ...valid, hoverKey: 'Meta' }, { ...valid, displayMode: 'bad' }, { ...valid, color: 'red' },
    { ...valid, cacheDays: 0 }, { ...valid, cacheMaxMB: 1025 }, { ...valid, cacheSelection: 1 },
    { ...valid, neverSites: ['https://example.test'] }, { ...valid, manualSites: [1] },
    { ...valid, customCss: 'x'.repeat(131073) }, { ...valid, engines: JSON.parse('{"__proto__":{}}') },
    ...[{ concurrency: 51 }, { batchSize: 1.5 }, { batchChars: 199 }, { temperature: 'NaN' },
      { temperature: 3 }, { model: [] }, { profiles: { 'https://other.test': { apiKey: 1, model: 'x' } } }]
      .map((patch) => d.merge(valid, engine(patch)))]) {
    await assert.rejects(d.handleSettingsMessage({ type: 'replaceSettings', settings: bad }));
  }
  assert.equal(db.writes, 1);
  assert.deepEqual(db.settings, previous);
});

test('specificity, never tie break, manual exceptions and sibling updates', async () => {
  const { d, db } = fixture({ alwaysSites: ['EXAMPLE.test.', 'child.example.test'], neverSites: ['child.example.test'] });
  const rule = (host) => d.siteRule(host, db.settings);
  assert.equal(rule('badexample.test'), 'default');
  assert.equal(rule('child.example.test'), 'never');
  const set = (host, rule) => d.saveSettings({ siteRule: { host, rule } });
  await Promise.all([set('sub.child.example.test', 'manual'), set('a.child.example.test', 'always')]);
  assert.equal(rule('x.sub.child.example.test'), 'manual');
  assert.equal(rule('a.child.example.test'), 'always');
  assert.equal(rule('other.example.test'), 'always');
  await set('sub.child.example.test', 'default');
  assert.equal(rule('sub.child.example.test'), 'never');
  await d.saveSettings({ siteChanges: { list: 'alwaysSites', add: ['new.test'], remove: ['example.test'] } });
  assert.equal(rule('new.test'), 'always');
  assert.equal(rule('a.child.example.test'), 'always');
});

async function page(script) {
  const env = fixture({ engine: 'openai', alwaysSites: ['example.test'] });
  const { ctx, chrome, d, db } = env;
  db.settings.engines = d.createDefaults().engines;
  db.settings.engines.openai.apiKey = 'test-only';
  const nodes = new Map();
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, add() {} }, events: {},
      addEventListener(type, fn) { this.events[type] = fn; },
      replaceChildren() {}, append() {}, setCustomValidity() {}, reportValidity() {},
      hasAttribute() { return false; }, closest() { return this; },
    });
    return nodes.get(selector);
  }
  const doc = Object.assign(node('document'), {
    documentElement: node('root'), getElementById: (id) => node('#' + id), createElement: () => node(Symbol()),
    querySelector: node, querySelectorAll: (selector) => selector === '[data-preset]' ? [node('preset')] : [],
  });
  node('preset').dataset.preset = '1';
  node('#applyAddress').disabled = true;
  chrome.storage.onChanged = { addListener(fn) { db.notify = (newValue) => fn({ settings: { newValue } }, 'local'); } };
  chrome.tabs = { query: async () => [{ id: 1 }], sendMessage: async () => ({ ok: true, data: { host: 'sub.example.test' } }) };
  Object.assign(ctx, { document: doc, location: {}, addEventListener() {}, setInterval() {}, Option: class {},
    alert(message) { throw new Error(message); } });
  await vm.runInContext(source(script), ctx);
  return { ...env, node, doc };
}

test('options keeps intermediate endpoints local and sends only confirmed changes', async () => {
  const { doc, node, db, d } = await page('options.js');
  const address = Object.assign(node('#address'), { value: 'https://half.test', type: 'url' });
  address.events.input();
  doc.events.change({ target: address });
  assert.equal(db.messages.length, 0);
  assert.equal(node('#testBtn').disabled, true);
  assert.equal(node('[data-key="engines.openai.apiKey"]').value, '');
  address.value = 'https://complete.test/v1';
  node('#applyAddress').events.click();
  await tick(); await tick();
  assert.deepEqual(db.messages[0].patch, engine({ baseUrl: address.value }));
  assert.equal(db.settings.engines.openai.apiKey, '');
  node('preset').events.click();
  await tick(); await tick();
  assert.deepEqual(db.messages[1].patch, engine({ baseUrl: d.OPENAI_PRESETS[1].baseUrl }));
  const target = Object.assign(node('target'), { dataset: { key: 'cacheSelection' }, type: 'checkbox', checked: true });
  doc.events.change({ target });
  assert.deepEqual(db.messages[2].patch, { cacheSelection: true });
});

test('test translation passes normalized settings, rejects empty text and restores button on exceptions', async () => {
  const { node, chrome, db } = await page('options.js');
  const button = node('#testBtn');
  const output = node('#testResult');
  for (const data of [[], ['  '], null, ['译文']]) {
    let request;
    chrome.runtime.sendMessage = async (msg) => { request = msg; return { ok: true, data }; };
    await button.events.click();
    assert.equal(request.type, 'translate');
    assert.equal(request.engine, 'openai');
    assert.equal(request.noCache, true);
    assert.equal(request.testSettings.cacheDays, 30);
    assert.equal(button.disabled, false);
    assert.equal(output.className, data?.[0] === '译文' ? 'test-result ok' : 'test-result err');
  }
  chrome.runtime.sendMessage = async () => { throw new Error('offline'); };
  await button.events.click();
  assert.equal(output.textContent, 'offline');
  assert.equal(button.disabled, false);
  assert.equal(db.writes, 0);
});

test('another window resetting settings removes stale credentials from both pages', async () => {
  for (const script of ['options.js', 'popup.js']) {
    const { ctx, db, d, node } = await page(script);
    assert.equal(vm.runInContext('settings.engines.openai.apiKey', ctx), 'test-only');
    db.notify(d.createDefaults());
    assert.equal(vm.runInContext('settings.engines.openai.apiKey', ctx), '');
    assert.equal(node('#previewText').textContent, d.SAMPLE['zh-CN']);
    assert.equal(db.messages.length, 0);
  }
});

test('popup sends a single host change and previews the selected language', async () => {
  const { ctx, db, node, d } = await page('popup.js');
  await vm.runInContext("setSiteRule('manual')", ctx);
  assert.deepEqual(db.messages[0].patch, { siteRule: { host: 'sub.example.test', rule: 'manual' } });
  assert.deepEqual(db.settings.alwaysSites, ['example.test']);
  await node('#targetLang').events.change({ target: { value: 'nl' } });
  assert.deepEqual(db.messages[1].patch, { targetLang: 'nl' });
  assert.equal(node('#previewText').textContent, d.SAMPLE.nl);
});
