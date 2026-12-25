const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

// Minimal FIFO transactions for the cache's two stores. No browser profile or disk DB.
function memoryDB() {
  const tables = new Map([['t', new Map([['legacy|source', 'legacy']])]]);
  const transactions = [];
  const db = {
    objectStoreNames: { contains: (name) => tables.has(name) },
    deleteObjectStore: (name) => tables.delete(name),
    createObjectStore(name) {
      tables.set(name, new Map());
      return { createIndex() {} };
    },
    transaction() {
      const jobs = [];
      const tx = { objectStore };
      function step() {
        if (jobs.length) {
          jobs.shift()();
          queueMicrotask(step);
        } else {
          tx.oncomplete();
          transactions.shift();
          if (transactions.length) queueMicrotask(transactions[0]);
        }
      }
      if (transactions.push(step) === 1) queueMicrotask(step);
      function request(fn, req = {}) {
        jobs.push(() => {
          req.result = fn();
          req.onsuccess?.();
        });
        return req;
      }
      function objectStore(name) {
        const table = tables.get(name);
        return {
          get: (key) => request(() => table.get(key)),
          put: (value, key) => request(() => table.set(key, value)),
          clear: () => request(() => table.clear()),
          index: () => ({
            openCursor() {
              const req = {};
              function next() {
                const first = [...table].sort((a, b) => a[1].created - b[1].created)[0];
                return first && {
                  primaryKey: first[0], value: first[1],
                  delete: () => request(() => table.delete(first[0])),
                  continue: () => request(next, req),
                };
              }
              return request(next, req);
            },
          }),
        };
      }
      return tx;
    },
  };
  return {
    tables, opens: 0,
    open(name, version) {
      this.opens++;
      this.version = version;
      const req = { result: db };
      queueMicrotask(() => {
        req.onupgradeneeded();
        req.onsuccess();
      });
      return req;
    },
  };
}

const ok = (data) => ({ ok: true, json: async () => data });
const page = (id) => ({ tab: { id }, url: 'https://example.org/' });
const options = { id: 'test', url: 'moz-extension://test/src/options.html' };
function worker(engine = 'microsoft', firefox = false) {
  const event = { addListener() {} };
  const calls = [], broadcasts = [];
  let listener, change;
  const chrome = {
    storage: { onChanged: { addListener(fn) { change = fn; } } },
    runtime: {
      id: 'test', getURL: (suffix) => 'moz-extension://test' + suffix,
      onMessage: { addListener(fn) { listener = fn; } }, onInstalled: event,
    },
    contextMenus: { onClicked: event }, commands: { onCommand: event },
    tabs: {
      query: async () => [{ id: 1 }, { id: 2 }],
      async sendMessage(id, msg) {
        broadcasts.push([id, msg.type]);
        if (id === 2) throw new Error('no receiver');
      },
    },
  };
  const indexedDB = memoryDB();
  const box = vm.createContext({ chrome, indexedDB, crypto: webcrypto, TextEncoder, URL, URLSearchParams,
    AbortController, setTimeout, clearTimeout, console, structuredClone,
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      return box.respond(url, init);
    },
    respond: (_, init) => ok(JSON.parse(init.body).map((text) => ({ translations: [{ text: 'T-' + text }] }))),
  });
  function load(...files) {
    for (const file of files) {
      const code = fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
      vm.runInContext(code, box, { filename: file });
    }
  }
  if (firefox) load('defaults.js', 'background/network.js', 'background/batch.js', 'background/engines.js',
    'background/cache.js', 'background/scheduler.js');
  else box.importScripts = load;
  load('background.js');
  const settings = structuredClone(box.DUET.DEFAULTS);
  settings.engine = engine;
  for (const id of ['openai', 'claude', 'gemini']) {
    settings.engines[id].apiKey = 'secret-' + id;
    settings.engines[id].baseUrl = `https://${id}.example.org/v1`;
  }
  box.DUET.loadSettings = async () => structuredClone(settings);
  const send = (msg, sender = page(1)) => new Promise((resolve) => {
    listener(msg, sender, (reply) => resolve(structuredClone(reply)));
  });
  const translate = (texts, extra, sender) => send({ type: 'translate', kind: 'page', texts, to: 'en', sessionId: 's', ...extra }, sender);
  const cancel = (sessionId = 's', sender) => send({ type: 'cancelTranslation', sessionId }, sender);
  return { box, settings, send, translate, cancel, indexedDB, broadcasts, calls,
    invalidate: () => change({ settings: {} }, 'local') };
}

function pending() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
module.exports = { worker, page, options, ok, pending };
