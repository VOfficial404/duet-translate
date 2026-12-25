const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class Element {
  constructor(localName = 'div') {
    this.localName = localName;
    this.nodeType = 1;
    this.isConnected = true;
    this.listeners = {};
    this.style = { setProperty() {} };
    this.classList = { toggle() {} };
    this.events = [];
    this.offsetHeight = this.offsetWidth = 40;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, extra = {}) {
    for (const fn of this.listeners[type] || []) fn({ type, ...extra });
  }
  dispatchEvent(e) { this.events.push(e.type); }
  setAttribute() {}
  setPointerCapture() {}
  closest() { return null; }
  getBoundingClientRect() { return { top: 80, height: 40, right: 90, bottom: 120 }; }
}
class Field extends Element {
  constructor() { super('input'); this.type = 'text'; this.value = 'sample'; }
  set value(v) { this.raw = v; }
  get value() { return this.raw; }
}

function setup() {
  const win = new Element();
  const host = new Element('duet-ui');
  const root = new Element();
  const nodes = new Map();
  const $ = (key) => {
    if (!nodes.has(key)) nodes.set(key, new Element());
    return nodes.get(key);
  };
  host.attachShadow = () => root;
  root.querySelector = $;
  const document = {
    createElement: () => host,
    documentElement: { appendChild(el) { el.isConnected = true; } },
  };
  const settings = { inputTranslate: true, selectionTranslate: true, targetLang: 'zh', inputTargetLang: 'en', floatBall: true };
  const requests = [], cancelled = [], notices = [], copies = [], saved = [];
  const ctx = {
    getSettings: () => settings, stats: () => ({}), isActive: () => false,
    togglePage() { ctx.toggles++; }, toggles: 0,
    toast: (...args) => notices.push(args), cancel: (id) => cancelled.push(id),
    isInLanguage: async () => false,
    translate(text, to, kind, id) {
      const work = deferred();
      requests.push({ text, to, kind, id, ...work });
      return work.promise;
    },
  };
  const timers = new Map();
  const env = vm.createContext({
    document, HTMLInputElement: Field, HTMLTextAreaElement: Field, Event,
    Date: { now: () => win.now || 0 }, addEventListener: win.addEventListener.bind(win),
    innerWidth: 800, innerHeight: 500, getSelection: () => win.selection,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout: (fn) => timers.delete(fn),
    requestAnimationFrame(fn) { fn(); },
    MutationObserver: class { constructor(fn) { win.mutate = fn; } observe() {} },
    navigator: { clipboard: { writeText: async (text) => copies.push(text) } },
    DUET: { ENGINES: {}, saveSettings: (patch) => saved.push(patch) },
  });
  for (const name of ['input', 'ui']) {
    const file = path.join(__dirname, '../src/content', `${name}.js`);
    vm.runInContext(fs.readFileSync(file, 'utf8'), env, { filename: file });
  }
  env.DuetInput.install(ctx);
  const ui = env.DuetUI.create(ctx);
  function spaces(target, n = 3, extra = {}) {
    document.activeElement = target;
    for (let i = 0; i < n; i++) {
      target[target instanceof Field ? 'value' : 'innerText'] += ' ';
      win.emit('input', { target, data: ' ', isTrusted: true, ...extra });
    }
  }
  function flush() {
    for (const [fn, delay] of timers) if (!delay) { timers.delete(fn); fn(); }
  }
  return { win, document, ctx, settings, requests, cancelled, copies, notices, saved, $, ui, spaces, flush };
}

test('spaces are trusted, fast, independent per field and outside composition', async () => {
  const { spaces, requests, win } = setup();
  const a = new Field(), b = new Field();
  spaces(a, 2);
  spaces(b, 1);
  assert.equal(requests.length, 0);
  win.now = 1000;
  spaces(a, 1);
  spaces(a, 3, { isComposing: true });
  spaces(a, 3, { isTrusted: false });
  spaces(a, 3, { inputType: 'insertFromPaste' });
  spaces(a, 2);
  assert.equal(requests.length, 0);
  spaces(a, 1, { data: '\u00a0' });
  assert.equal(requests.length, 1);
  const { text, to, kind, resolve } = requests[0];
  assert.deepEqual([text, to, kind], ['sample', 'en', 'input']);
  resolve('translated');
  await tick();
  assert.equal(a.value, 'translated');
  assert.deepEqual(a.events, ['input', 'change']);
  assert.equal(b.value, 'sample ');
});

for (const reason of ['blur', 'compositionstart', 'manual', 'detached', 'focus', 'undo']) {
  test(`preserve input and offer copy after ${reason}`, async () => {
    const { spaces, requests, win, notices, copies, document } = setup();
    const target = new Field();
    spaces(target);
    if (reason === 'manual') target.value = 'new draft';
    if (reason === 'focus') document.activeElement = new Field();
    if (reason === 'detached') target.isConnected = false;
    if (reason === 'undo') win.emit('input', { target, data: null });
    win.emit(reason, { target });
    if (reason === 'compositionstart') win.emit('compositionend', { target });
    const before = target.value;
    requests[0].resolve('translation');
    await tick();
    assert.equal(target.value, before);
    assert.deepEqual(target.events, []);
    await notices.at(-1)[2].run();
    assert.deepEqual(copies, ['translation']);
  });
}

test('rich editors preserve markup and replaced text nodes with identical text', async () => {
  for (const mode of ['markup', 'replaced', 'plain']) {
    const { spaces, requests, notices } = setup();
    const el = new Element();
    el.isContentEditable = true;
    el.innerText = 'draft';
    const node = { nodeType: mode === 'markup' ? 1 : 3, data: 'draft   ' };
    el.firstChild = el.lastChild = node;
    spaces(el);
    if (mode === 'replaced') el.firstChild = el.lastChild = { ...node };
    requests[0].resolve('result');
    await tick();
    assert.equal(node.data, mode === 'plain' ? 'result' : 'draft   ');
    if (mode !== 'plain') {
      assert.equal(el.firstChild.data, 'draft   ');
      assert.equal(notices.at(-1)[2].label, '复制译文');
    }
  }
});

test('new input request supersedes the previous one and handles errors', async () => {
  const { spaces, requests, cancelled, notices } = setup();
  const el = new Field();
  spaces(el);
  spaces(el);
  assert.deepEqual(cancelled, [requests[0].id]);
  requests[1].resolve('new');
  await tick();
  requests[0].resolve('old');
  await tick();
  assert.equal(el.value, 'new');
  assert.equal(notices.at(-1)[0], '');
  spaces(el);
  requests[2].reject(new Error('offline'));
  await tick();
  assert.equal(notices.at(-1)[0], '输入框翻译失败：offline');
});

test('right-click translation reverses direction asynchronously and ignores older replies', async () => {
  const { ui, ctx, requests, cancelled, $ } = setup();
  ctx.isInLanguage = async (text, lang) => text === 'old' && lang === 'zh';
  const old = ui.showBubble('old', null);
  await tick();
  const latest = ui.showBubble('latest', new Element().getBoundingClientRect());
  await tick();
  assert.deepEqual(requests.map((r) => [r.to, r.kind]), [['en', 'selection'], ['zh', 'selection']]);
  assert.deepEqual(cancelled, [requests[0].id]);
  requests[1].resolve('current');
  await latest;
  requests[0].reject(new Error('late'));
  await old;
  assert.equal($('.bubble-body').textContent, 'current');
  assert.equal($('.copy').hidden, false);
});

test('dismiss during detection and Escape during translation prevent reopening', async () => {
  const { ui, ctx, requests, cancelled, win, $ } = setup();
  const detection = deferred();
  ctx.isInLanguage = () => detection.promise;
  const first = ui.showBubble('first');
  ui.dismiss();
  detection.resolve(true);
  await first;
  assert.equal(requests.length, 0);
  const second = ui.showBubble('second');
  await tick();
  win.emit('keydown', { key: 'Escape' });
  assert.equal(cancelled.at(-1), requests[0].id);
  requests[0].resolve('late');
  await second;
  assert.equal($('.bubble').hidden, true);
});

test('deferred mouseup respects dismissal and UI events, icon click shows errors', async () => {
  const { win, ui, flush, $, requests } = setup();
  const anchor = new Element();
  win.selection = { anchorNode: anchor, rangeCount: 1, toString: () => ' selected ', getRangeAt: () => anchor };
  win.emit('mouseup', { button: 0 });
  ui.dismiss();
  flush();
  win.emit('mouseup', { button: 0, composedPath: () => [ui.host] });
  flush();
  assert.equal($('.sel-icon').hidden, true);
  win.emit('mouseup', { button: 0 });
  flush();
  assert.equal($('.sel-icon').hidden, false);
  $('.sel-icon').emit('click');
  await tick();
  assert.equal(requests[0].text, 'selected');
  requests[0].reject(new Error('offline'));
  await tick();
  assert.equal($('.bubble-body').textContent, '翻译失败：offline');
  win.emit('mousedown');
  assert.equal($('.bubble').hidden, true);
});

test('ball click toggles, drag saves position without toggling, host reattaches', () => {
  const { win, ui, ctx, saved, $ } = setup();
  const ball = $('.ball');
  ball.emit('pointerdown', { clientY: 100 });
  ball.emit('pointerup');
  ball.emit('pointerdown', { clientY: 100 });
  ball.emit('pointermove', { clientY: 130 });
  ui.update();
  assert.equal($('.dock').style.top, '130px');
  ball.emit('pointerup');
  assert.equal(ctx.toggles, 1);
  assert.equal(saved.length, 1);
  ui.host.isConnected = false;
  win.mutate();
  assert.equal(ui.host.isConnected, true);
});
