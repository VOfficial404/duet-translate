const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
const manifest = JSON.parse(read('manifest.json'));

test('all declared assets and extension-page dependencies exist and JS parses', () => {
  const paths = new Set([...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...manifest.background.scripts, manifest.background.service_worker]);
  for (const script of manifest.content_scripts) {
    for (const name of [...script.js, ...script.css]) paths.add(name);
  }
  for (const name of [manifest.action.default_popup, manifest.options_ui.page]) {
    const doc = read(name);
    for (const ref of doc.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:href|src)="([^"]+)"/g)) {
      paths.add(path.posix.join(path.posix.dirname(name), ref[1]));
    }
    assert.ok(doc.indexOf('src="defaults.js"') >= 0 && doc.indexOf('src="defaults.js"') < doc.lastIndexOf('<script'));
  }
  for (const name of paths) {
    assert.ok(read(name).length, name);
    if (name.endsWith('.js')) new vm.Script(read(name), { filename: name });
  }
});

test('Firefox background load order equals the Chromium worker import order', () => {
  const event = { addListener() {} };
  const chrome = { storage: { onChanged: event }, commands: { onCommand: event }, contextMenus: { onClicked: event },
    runtime: { onInstalled: event, onMessage: event } };
  const imports = [];
  const env = { chrome, URL, TextEncoder, importScripts: (...names) => imports.push(...names.map(n => 'src/' + n)) };
  vm.runInNewContext(read(manifest.background.service_worker), env);
  assert.deepEqual([...imports, manifest.background.service_worker], manifest.background.scripts);
  const firefox = vm.createContext({ chrome, URL, TextEncoder });
  for (const name of manifest.background.scripts) vm.runInContext(read(name), firefox, { filename: name });
  assert.equal(typeof firefox.DUET_BG.schedule, 'function');
});

test('Firefox uses the Promise namespace for storage and messages even when chrome is callback-only', async () => {
  const calls = [];
  const browser = { runtime: { id: 'example', sendMessage: async msg => {
    calls.push(msg.type); return { ok: true, data: ['translated'] };
  } }, storage: { local: { get: async () => ({ settings: { targetLang: 'it' } }) } } };
  const env = vm.createContext({ browser, chrome: {}, URL, DOMException });
  for (const name of manifest.content_scripts[0].js.slice(0, -1)) vm.runInContext(read(name), env, { filename: name });
  const settings = await env.DUET.loadSettings();
  assert.equal(settings.targetLang, 'it');
  assert.equal(typeof env.DuetPage.create, 'function');
  assert.equal(typeof env.DuetUI.create, 'function');
  assert.equal(typeof env.DuetInput.install, 'function');
  assert.equal(await env.DuetTasks.interactive(() => settings).translate('test', 'it', 'selection', 's'), 'translated');
  assert.deepEqual(calls, ['translate']);
});
