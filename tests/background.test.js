const test = require('node:test');
const assert = require('node:assert/strict');
const { worker, page, options, ok, pending } = require('./helpers/background');

const turn = () => new Promise((resolve) => setImmediate(resolve));
const chat = (content) => ok({ choices: [{ message: { content } }] });
const google = (text) => ok([[[text]]]);

test('Firefox scripts and Chrome importScripts share all five adapters', async () => {
  for (const engine of ['microsoft', 'google', 'openai', 'claude', 'gemini']) {
    const { box, calls, translate } = worker(engine, engine !== 'microsoft');
    if (engine !== 'microsoft') box.respond = () => ({
      google: google('T-x'), openai: chat('<think>ignore</think>T-x'),
      claude: ok({ content: [{ type: 'text', text: 'T-x' }] }),
      gemini: ok({ candidates: [{ content: { parts: [{ thought: true, text: 'ignore' }, { text: 'T-x' }] } }] }),
    })[engine];
    assert.deepEqual(await translate(['x'], { noCache: true }), { ok: true, data: ['T-x'] });
    assert.equal(calls[0].redirect, 'error');
    assert.equal(calls[0].credentials, 'omit');
    assert.ok(!calls[0].url.includes('secret'));
    if (engine === 'claude') assert.equal(calls[0].headers['x-api-key'], 'secret-claude');
    if (engine === 'gemini') assert.equal(calls[0].headers['x-goog-api-key'], 'secret-gemini');
  }
});

test('ambiguous batches discard every result and retry individually at concurrency one', async () => {
  for (const output of ['[[1]] merged', '[[2]] b\n[[1]] a', '[[1]] a\n[[1]] b', '[[1]] a\n[[3]] c\n[[2]] b',
    'intro\n[[1]] a\n[[2]] b', '[[1]] a [[9]] c\n[[2]] b', '[[1]]\n[[2]] b']) {
    const { settings, box, calls, translate } = worker('openai');
    settings.engines.openai.concurrency = 1;
    box.respond = (_, init) => {
      const text = JSON.parse(init.body).messages[1].content;
      return chat(calls.length === 1 ? output : 'safe-' + text);
    };
    for (let i = 0; i < 2; i++) assert.deepEqual((await translate(['a', 'b'])).data, ['safe-a', 'safe-b']);
    assert.equal(calls.length, 3);
  }
});

test('valid batches, marker-bearing source isolation, duplicate order and character limits', async () => {
  const { settings, box, calls, translate } = worker('openai');
  settings.engines.openai.batchChars = 3;
  box.respond = (_, init) => {
    const text = JSON.parse(init.body).messages[1].content;
    return chat(text.startsWith('Translate') ? '[[1]] A\n[[2]] BB' : text.toUpperCase());
  };
  assert.deepEqual((await translate(['a', 'bb', 'c', '[[1]] d', 'a'])).data, ['A', 'BB', 'C', '[[1]] D', 'A']);
  assert.equal(calls.length, 3);
});

test('overlapping texts share work while tab and session cancellation remain independent', async () => {
  const { box, calls, translate, cancel } = worker();
  const deferred = pending();
  box.respond = () => deferred.promise;
  const a = translate(['a', 'b', 'a'], { noCache: true });
  const b = translate(['b'], { noCache: true }, page(2));
  const c = translate(['b'], { noCache: true, sessionId: 'other' });
  await turn();
  assert.equal(calls.length, 1);
  await cancel();
  assert.match((await a).error, /取消/);
  await cancel('other');
  assert.match((await c).error, /取消/);
  assert.equal(calls[0].signal.aborted, false);
  deferred.resolve(ok(['A', 'B'].map((text) => ({ translations: [{ text }] }))));
  assert.deepEqual((await b).data, ['B']);
});

test('shared queue enforces concurrency and prunes cancelled texts before sending', async () => {
  const { box, settings, translate, cancel, calls } = worker();
  settings.engines.microsoft.concurrency = 2;
  settings.engines.microsoft.batchSize = 2;
  const gate = pending();
  const respond = box.respond;
  box.respond = async (...args) => {
    await gate.promise;
    return respond(...args);
  };
  const first = translate(['1', '2', '3', '4'], { noCache: true, sessionId: 'first' });
  const stopped = translate(['drop', 'keep'], { noCache: true });
  const shared = translate(['keep'], { noCache: true }, page(2));
  await turn();
  assert.equal(calls.length, 2);
  await cancel();
  assert.match((await stopped).error, /取消/);
  gate.resolve();
  assert.deepEqual((await first).data, ['T-1', 'T-2', 'T-3', 'T-4']);
  assert.deepEqual((await shared).data, ['T-keep']);
  assert.deepEqual(calls.map((call) => JSON.parse(call.body)), [['1', '2'], ['3', '4'], ['keep']]);
});

test('last cancellation aborts fetch, drops queued tasks and releases the slot', async () => {
  const { settings, box, calls, translate, cancel } = worker('google');
  settings.engines.google.concurrency = 1;
  box.respond = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('aborted'))));
  const first = translate(['a', 'b', 'c'], { kind: 'input' });
  const second = translate(['d'], { kind: 'input' });
  await turn();
  assert.equal(calls.length, 1);
  await cancel();
  for (const reply of await Promise.all([first, second])) assert.match(reply.error, /取消/);
  await turn();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls.length, 1);
  box.respond = () => google('new');
  assert.deepEqual((await translate(['a'], { kind: 'input' })).data, ['new']);
});

test('network and 429 retry, 401 hides payload, retry delay is cancellable', async () => {
  const { box, calls, translate, cancel } = worker('google');
  const timers = [];
  box.setTimeout = (fn, ms) => {
    timers.push(ms);
    return setTimeout(fn, ms < 60000 ? 0 : ms);
  };
  box.respond = () => {
    if (calls.length === 1) throw Error('secret');
    if (calls.length === 2) return { status: 429, headers: { get: () => '99' } };
    return google('ok');
  };
  assert.deepEqual((await translate(['a'], { noCache: true })).data, ['ok']);
  assert.deepEqual(timers, [60000, 800, 60000, 20000, 60000]);
  box.respond = () => ({ status: 401, text: async () => 'secret' });
  const reply = await translate(['a'], { noCache: true });
  assert.match(reply.error, /401/);
  assert.doesNotMatch(reply.error, /secret/);
  box.setTimeout = setTimeout;
  box.respond = () => ({ status: 503 });
  const waiting = translate(['a'], { noCache: true });
  await turn();
  await cancel();
  assert.match((await waiting).error, /取消/);
  assert.equal(calls.length, 5);
});

test('unsaved tests require extension page, normalize settings and isolate endpoint credentials', async () => {
  const { settings, box, calls, translate, send, indexedDB } = worker('openai');
  const testSettings = structuredClone(settings);
  testSettings.engines.openai.baseUrl = 'https://NEW.example.org:443/v1/';
  const msg = { testSettings, noCache: true };
  assert.match((await translate(['a'], msg)).error, /扩展/);
  assert.match((await translate(['a'], msg, options)).error, /API Key/);
  const patch = { engines: { openai: testSettings.engines.openai } };
  assert.match((await send({ type: 'saveSettings', patch }, options)).error, /API Key/);
  assert.equal(calls.length, 0);
  testSettings.engines.openai.apiKey = ' new ';
  box.respond = () => chat('ok');
  assert.equal((await translate(['a'], msg, options)).ok, true);
  assert.equal(calls[0].url, 'https://new.example.org/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer new');
  assert.equal(indexedDB.opens, 0);
});

test('all settings messages delegate and invalidate even without storage events', async () => {
  const { box, translate, send, settings } = worker();
  let loads = 0;
  box.DUET.loadSettings = async () => { loads++; return settings; };
  for (const type of ['saveSettings', 'replaceSettings', 'resetSettings']) {
    await translate([], { noCache: true });
    const before = loads;
    box.DUET.handleSettingsMessage = async (msg, sender) => {
      assert.equal(msg.type, type);
      assert.equal(sender, options);
      return settings;
    };
    assert.deepEqual((await send({ type }, options)).data, settings);
    await translate([], { noCache: true });
    assert.equal(loads, before + 1);
  }
});
