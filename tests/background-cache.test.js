const test = require('node:test');
const assert = require('node:assert/strict');
const { worker, ok, options, pending } = require('./helpers/background');

const chat = (content) => ok({ choices: [{ message: { content } }] });
const ms = (text) => ok([{ translations: [{ text }] }]);

test('migration drops raw v1 keys, canonical URL hits and inference settings partition digests', async () => {
  const { settings, calls, box, indexedDB, invalidate, translate } = worker('openai');
  const cfg = settings.engines.openai;
  settings.systemPrompt = 'private-prompt';
  box.respond = () => chat('result' + calls.length);
  const run = async (to = 'en') => {
    invalidate();
    return (await translate(['private-source'], { to })).data;
  };
  assert.deepEqual(await run(), ['result1']);
  assert.equal(indexedDB.version, 2);
  cfg.baseUrl = 'https://OPENAI.example.org:443/v1///';
  assert.deepEqual(await run(), ['result1']);
  cfg.baseUrl += 'different';
  cfg.apiKey = 'second-key';
  assert.deepEqual(await run(), ['result2']);
  cfg.baseUrl = 'https://openai.example.org/other';
  assert.deepEqual(await run(), ['result3']);
  cfg.model += '-next';
  assert.deepEqual(await run(), ['result4']);
  settings.systemPrompt += '-next';
  assert.deepEqual(await run(), ['result5']);
  cfg.temperature = '0';
  assert.deepEqual(await run(), ['result6']);
  assert.deepEqual(await run('fr'), ['result7']);
  const entries = [...indexedDB.tables.get('t')];
  assert.equal(entries.length, 7);
  for (const [key] of entries) assert.match(key, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(entries), /legacy|private-source|private-prompt|secret-openai|second-key/);
});

test('private modes neither open storage nor consume existing hits, selection is opt in', async () => {
  const { settings, calls, translate, indexedDB, invalidate } = worker();
  const modes = [{ kind: 'input' }, { kind: 'selection' }, { noCache: true }];
  for (const mode of modes) await translate(['a'], mode);
  assert.equal(indexedDB.opens, 0);
  await translate(['a']);
  await translate(['a'], { kind: 'hover' });
  assert.equal(calls.length, 4);
  for (const mode of modes) await translate(['a'], mode);
  assert.equal(calls.length, 7);
  settings.cacheSelection = true;
  invalidate();
  await translate(['a'], { kind: 'selection' });
  assert.equal(calls.length, 7);
  assert.equal(indexedDB.tables.get('t').size, 1);
});

test('cache defaults, oldest eviction, oversized skip, expiry and byte counter', async () => {
  const { settings, calls, box, translate, indexedDB } = worker();
  const defaults = box.DUET_BG.cache.policy({}, {}, 0);
  assert.equal(defaults.max, 50 * 1024 ** 2);
  assert.equal(defaults.ttl, 30 * 86400000);
  let now = Date.now();
  box.Date = { now: () => now };
  settings.cacheMaxMB = 1;
  settings.cacheDays = 1;
  box.respond = (_, init) => ms(JSON.parse(init.body)[0].repeat(200000));
  await translate(['甲']);
  now++;
  await translate(['乙']);
  const table = indexedDB.tables.get('t');
  assert.equal(table.size, 1);
  const [record] = table.values();
  assert.ok(record.value.startsWith('乙'));
  assert.equal(record.bytes, indexedDB.tables.get('meta').get('bytes'));
  assert.ok(record.bytes >= 600000 && record.bytes <= 1024 ** 2);
  await translate(['乙']);
  assert.equal(calls.length, 2);
  await translate(['超大']);
  assert.equal(table.size, 1);
  now += 86400000;
  await translate(['乙']);
  assert.equal(calls.length, 4);
  assert.equal(table.size, 1);
  assert.equal([...table.values()][0].created, now);
});

test('clear broadcasts to all tabs and isolates both old writes and new subscribers', async () => {
  const { box, send, translate, broadcasts, calls, indexedDB } = worker();
  await translate(['cached']);
  const started = pending();
  const response = pending();
  box.respond = () => { started.resolve(); return response.promise; };
  const old = translate(['pending']);
  await started.promise;
  assert.equal((await send({ type: 'clearCache' })).ok, true);
  assert.deepEqual(broadcasts, [[1, 'cacheCleared'], [2, 'cacheCleared']]);
  assert.equal(indexedDB.tables.get('t').size, 0);
  assert.equal(indexedDB.tables.get('meta').size, 0);
  box.respond = () => ms('fresh');
  assert.deepEqual((await translate(['pending'])).data, ['fresh']);
  response.resolve(ms('stale'));
  await old;
  assert.deepEqual((await translate(['pending'])).data, ['fresh']);
  assert.equal(calls.length, 3);
  assert.equal(indexedDB.tables.get('t').size, 1);
});

test('real settings handler switches endpoints without forwarding previous Authorization', async () => {
  const { box, settings, send, translate, calls } = worker('openai');
  let stored = settings;
  box.chrome.storage.local = {
    get: async () => ({ settings: stored }),
    set: async (data) => { stored = data.settings; },
  };
  box.DUET.loadSettings = async () => stored;
  box.respond = () => chat('done');
  await translate(['a']);
  assert.equal(calls[0].headers.Authorization, 'Bearer secret-openai');
  const patch = { engines: { openai: { baseUrl: 'https://other.example.org/v1', model: 'new-model' } } };
  const reply = await send({ type: 'saveSettings', patch }, options);
  assert.equal(reply.ok, true, reply.error);
  assert.equal(stored.engines.openai.apiKey, '');
  assert.equal((await translate(['a'])).ok, true);
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].url, 'https://other.example.org/v1/chat/completions');
  assert.doesNotMatch(JSON.stringify(calls[1]), /secret-openai/);
});
