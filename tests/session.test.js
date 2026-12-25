const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const tick = () => new Promise(resolve => setImmediate(resolve));
function load() {
  const timers = new Map(), messages = [], cancelled = [];
  let timer = 0;
  const context = vm.createContext({
    DOMException, DuetDOM: {},
    setTimeout(fn) { timers.set(++timer, fn); return timer; },
    clearTimeout(n) { timers.delete(n); },
    chrome: {
      i18n: { detectLanguage: (_, reply) => reply({ isReliable: true, languages: [{ language: 'en' }] }) },
      runtime: { sendMessage(msg) {
        if (msg.type === 'cancelTranslation') { cancelled.push(msg.sessionId); return Promise.resolve(); }
        return new Promise(resolve => messages.push({ ...msg, answer: data => resolve({ ok: true, data }) }));
      } },
    },
  });
  for (const file of ['defaults.js', 'shared/languages.js', 'content/session.js', 'content/page.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), context, { filename: file });
  }
  const settings = { targetLang: 'zh-CN', engine: 'microsoft', engines: { microsoft: { batchSize: 4, batchChars: 200, concurrency: 4 } } };
  const memo = context.DuetTasks.memoize(2);
  const create = () => context.DuetTasks.create({ settings, memo, loading() {}, isCurrent: () => true,
    finish: (u, t) => { u.value = t; }, failure: (u, e) => { u.error = e; }, update() {}, report() {} });
  return { context, settings, create, memo, messages, cancelled, run() {
    const list = [...timers.values()]; timers.clear();
    return Promise.all(list.map(fn => fn()));
  } };
}

test('a stop during detection sends no translation', async () => {
  const t = load();
  t.settings.targetLang = 'fr';
  let release;
  t.context.chrome.i18n.detectLanguage = (_, cb) => { release = cb; };
  const s = t.create();
  s.enqueue({ text: 'A paragraph in English' });
  const done = t.run();
  s.dispose();
  release({ languages: [{ language: 'en', percentage: 100 }] });
  await done;
  assert.equal(t.messages.length, 0);
});

test('a stale reply cannot touch the next session or refill its memo', async () => {
  const t = load();
  const old = t.create();
  const u = { text: 'Old paragraph' };
  old.enqueue(u);
  const done = t.run();
  await tick();
  old.dispose();
  const next = t.create();
  next.enqueue({ text: 'New paragraph' });
  const fresh = t.run();
  await tick();
  assert.deepEqual(t.cancelled, [t.messages[0].sessionId]);
  t.messages[0].answer(['迟到']);
  await done;
  assert.equal(next.stats().pending, 1);
  assert.equal(t.memo.size, 0);
  assert.equal(u.value, undefined);
  t.memo.clear();
  t.messages[1].answer(['正常']);
  await fresh;
  assert.equal(t.memo.size, 0);
  assert.equal(next.stats().done, 1);
});

test('long paragraphs are split within both limits, preserve separators and assemble in order', async () => {
  const t = load();
  const original = 'First ' + 'a'.repeat(192) + '😀.\n  ' + 'b'.repeat(501) + '   \nend';
  const u = { text: original }, v = { text: original };
  const session = t.create();
  session.enqueue(u); session.enqueue(v);
  const done = t.run();
  await tick();
  assert.ok(t.messages.length >= 3);
  for (const m of [...t.messages].reverse()) {
    assert.ok(m.texts.length <= 4 && m.texts.join('').length <= 200);
    assert.ok(m.texts.every(s => s.isWellFormed()));
    m.answer(m.texts.map(s => s.toUpperCase()));
  }
  await done;
  assert.equal(u.value, original.toUpperCase());
  assert.equal(v.value, u.value);
  assert.equal(session.stats().done, 2);
  session.drop(u);
  assert.equal(session.stats().done, 1);
  const n = t.messages.length;
  session.enqueue({ text: original });
  await t.run();
  assert.equal(t.messages.length, n);
});

test('failed and retried units are counted once, without rescanning all units', async () => {
  const t = load(), s = t.create();
  const u = { text: 'first' }, v = { text: 'second' };
  s.enqueue(u); s.enqueue(v);
  const first = t.run();
  await tick();
  t.messages[0].answer(['第一', null]);
  await first;
  assert.deepEqual({ ...s.stats() }, { done: 1, failed: 1, pending: 0 });
  s.enqueue(v); s.enqueue(v);
  const retry = t.run();
  await tick();
  assert.deepEqual({ ...s.stats() }, { done: 1, failed: 0, pending: 1 });
  t.messages[1].answer(['第二']);
  await retry;
  assert.deepEqual({ ...s.stats() }, { done: 2, failed: 0, pending: 0 });
});

test('memo has a hard LRU bound and rejects old fills', () => {
  const { memo } = load();
  const epoch = memo.epoch;
  memo.set('A', 'a', epoch); memo.set('B', 'b', epoch); memo.get('A'); memo.set('C', 'c', epoch);
  assert.equal(memo.get('B'), undefined);
  assert.equal(memo.size, 2);
  memo.clear(); memo.set('A', 'old', epoch);
  assert.equal(memo.size, 0);
});

test('interactive cancellation stops subsequent chunks and does not use page memo', async () => {
  const t = load();
  const i = t.context.DuetTasks.interactive(() => t.settings);
  const result = i.translate('a'.repeat(501), 'en', 'input', 'edit');
  assert.equal(t.messages[0].texts[0].length, 200);
  i.cancel('edit');
  t.messages[0].answer(['first']);
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(t.messages.length, 1);
  assert.deepEqual(t.cancelled, ['edit']);
  assert.equal(t.memo.size, 0);
});

test('same-script languages use detection and Chinese variants remain distinct', async () => {
  const { context } = load();
  const { isInLanguage } = context.DuetLanguage;
  for (const [text, to, expected] of [
    ['学习汉语与软件开发', 'zh-TW', false], ['學習漢語與軟體開發', 'zh-CN', false],
    ['学习汉语', 'zh-CN', true], ['這是中文繁體測試', 'zh-TW', true],
    ['Hello world', 'en', true], ['Hello world', 'fr', false], ['สวัสดีครับ', 'th', true],
  ]) assert.equal(await isInLanguage(text, to), expected, `${text} -> ${to}`);
  context.chrome.i18n.detectLanguage = (_, reply) => reply({ languages: [{ language: 'ar', percentage: 100 }] });
  assert.equal(await isInLanguage('مرحبا بالعالم', 'ar'), true);
});

test('dirty siblings require one parent walk each and nested roots are deduplicated', () => {
  const { context } = load();
  let visits = 0;
  const root = { parentElement: null };
  const siblings = Array.from({ length: 1000 }, () => ({ get parentElement() { visits++; return root; } }));
  const filtered = context.DuetPage.topRoots(new Set(siblings));
  assert.equal(filtered.length, 1000);
  assert.equal(visits, 1000);
  assert.deepEqual([...context.DuetPage.topRoots(new Set([root, ...siblings]))], [root]);
});
