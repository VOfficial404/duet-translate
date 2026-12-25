// Exercise the packaged extension with a private Chromium profile and a loopback-only mock service.
// Run `bun scripts/pack.ts` first. Pass a Chromium / Chrome for Testing binary via CHROMIUM_PATH.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(readFileSync(join(root, 'manifest.json'))).version;
function chromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const dir = join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (existsSync(dir)) {
    for (const entry of readdirSync(dir).sort().reverse()) {
      const exe = join(dir, entry, 'chrome-win64', 'chrome.exe');
      if (entry.startsWith('chromium-') && existsSync(exe)) return exe;
    }
  }
  throw new Error('Set CHROMIUM_PATH to Chromium or Chrome for Testing with unpacked extension support');
}
const binary = chromium();
const temp = mkdtempSync(join(root, '.browser-check-'));
const ext = join(temp, 'extension');
const profile = join(temp, 'profile');
const sent = [], exceptions = [];
const fixture = `<!doctype html><html lang="en"><body>
  <p id="first">A public paragraph <a id="link" href="#test">source</a><input value="excluded-control"><img alt="picture">
    <span contenteditable="true">excluded-editor</span><span translate="no">excluded-translate</span>
    <span class="notranslate">excluded-class</span><code>excluded-code</code><button>excluded-button</button></p>
  <p id="second">Another visible sentence</p><textarea id="input"></textarea><input id="next">
  <div id="loose">Before a block <p>Inside a block</p>After a block</div>
  <div style="height:2500px"></div><p id="far">Far below the viewport</p></body></html>`;
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }); res.end(fixture); return;
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404); res.end(); return; }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const text = JSON.parse(raw).messages.at(-1).content;
  sent.push(text);
  if (text.includes('Slow')) await delay(350);
  const content = text.startsWith('Translate every paragraph')
    ? text.split('\n').filter(s => /^\[\[\d+\]\]/.test(s)).map(s => s.replace(']] ', ']] 译-')).join('\n')
    : `译-${text}`;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
let browser, socket, command;
async function waitFor(check, label, ms = 7000) {
  const end = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  throw new Error(`Timeout: ${label}. ${exceptions.join(' | ')}`);
}
async function connect(url) {
  socket = new WebSocket(url);
  const pending = new Map();
  let n = 0;
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (!pending.has(msg.id)) return;
    const { resolve, reject, timeout } = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(timeout);
    if (msg.error) reject(Error(msg.error.message)); else resolve(msg.result);
  });
  await once(socket, 'open');
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++n;
    const timeout = setTimeout(() => { pending.delete(id); reject(Error(`No response to ${method}`)); }, 12000);
    pending.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ method, params, sessionId, id }));
  });
}
async function attach(targetId) {
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => command(method, params, sessionId);
  await send('Runtime.enable');
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  return { send, evaluate };
}
async function open(url) {
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' });
  const page = await attach(targetId);
  await page.send('Page.navigate', { url });
  await waitFor(() => page.evaluate(`document.readyState === 'complete' && location.href === ${JSON.stringify(url)}`), 'navigation');
  return page;
}
try {
  execFileSync('unzip', ['-q', join(root, `dist/duet-translate-${version}-chromium.zip`), '-d', ext]);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = spawn(binary, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-gpu', '--remote-debugging-port=0',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    `--user-data-dir=${profile}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let endpoint = '', startupError;
  browser.on('error', err => { startupError = err; });
  browser.stderr.on('data', data => { endpoint ||= data.toString().match(/DevTools listening on (ws:\/\/\S+)/)?.[1] || ''; });
  await waitFor(() => { if (startupError) throw startupError; return endpoint; }, 'browser launch', 12000);
  command = await connect(endpoint);
  const { product } = await command('Browser.getVersion');
  console.log(`Running installer checks on ${product}`);
  let worker;
  try {
    worker = await waitFor(async () => (await command('Target.getTargets')).targetInfos.find(t =>
      t.type === 'service_worker' && t.url.endsWith('/src/background.js')), 'loading the extension service worker');
  } catch (error) {
    // Chrome Stable may ignore --load-extension entirely. Check our fresh profile
    // before attributing a missing service worker to the build itself.
    const manager = await open('chrome://extensions/');
    const loaded = await manager.evaluate(`(async () => {
      if (!chrome.developerPrivate?.getExtensionsInfo) return null;
      const entries = await chrome.developerPrivate.getExtensionsInfo({});
      const item = entries.find(e => e.name?.includes('Duet Translate'));
      return item ? {state:item.state,errors:item.manifestErrors?.length || 0} : false;
    })()`).catch(() => null);
    if (loaded === false) throw Error('Package absent from the isolated profile. Use Chrome for Testing or Chromium with --load-extension support.');
    if (loaded) console.error('Extension state:', loaded);
    throw error;
  }
  const options = await open(worker.url.replace('background.js', 'options.html#engine'));
  const op = options.evaluate;
  await waitFor(() => op('!!document.querySelector("#testBtn")'), 'settings startup');
  const set = patch => op(`DUET.saveSettings(${JSON.stringify(patch)}).then(s => s.engine)`);
  await set({ engine: 'openai', engines: { openai: { baseUrl: origin + '/v1', model: 'offline', batchChars: 200 } } });
  await options.send('Page.reload');
  await waitFor(() => op(`document.querySelector('#address')?.value === '${origin}/v1'`), 'load loopback settings');
  await op('document.querySelector("#testBtn").click()');
  await waitFor(() => op('!!document.querySelector("#testResult.ok")'), 'test translation');
  assert.equal(sent.length, 1);
  console.log('PASS packaged service worker, settings page and loopback test translation');
  const page = await open(origin + '/');
  const ev = page.evaluate;
  const tab = await op(`chrome.tabs.query({url: '${origin}/*'}).then(t => t[0].id)`);
  const message = type => op(`chrome.tabs.sendMessage(${tab}, {type:'${type}'})`);
  const state = () => message('getState');
  await waitFor(() => ev('!!document.querySelector("duet-ui")?.shadowRoot'), 'content initialization');
  await message('start');
  await waitFor(async () => (await state()).done === 5, 'initial paragraphs and loose runs');
  assert.equal(await ev('document.querySelectorAll(".duet-inner").length'), 5);
  assert(!sent.some(t => /excluded-|Far below/.test(t)), 'a protected or offscreen region was sent');
  const count = () => op(`new Promise((resolve, reject) => {
    const open = indexedDB.open('duet-cache'); open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result; const r = db.transaction('t').objectStore('t').count();
    r.onsuccess = () => { resolve(r.result); db.close(); }; r.onerror = () => reject(r.error); };
  })`);
  assert.equal(await count(), 5);
  const cold = sent.length;
  await message('stop'); await message('start');
  await waitFor(async () => (await state()).done === 5, 'repeat translation');
  assert.equal(sent.length, cold);
  await message('stop');
  assert.equal(await op(`chrome.runtime.sendMessage({type:'clearCache'}).then(r => r.ok)`), true);
  assert.equal(await count(), 0);
  await message('start');
  await waitFor(async () => (await state()).done === 5, 'translation after cache clear');
  assert(sent.length > cold, 'page memo survived clear');
  console.log('PASS lazy scan, protected descendants, loose runs, real IndexedDB, clear across tabs');
  await set({ displayMode: 'translation' });
  await waitFor(() => ev('!document.querySelector("#first").firstChild.data.includes("public")'), 'hide original');
  assert(await ev(`[...document.querySelectorAll('#first a,#first input,#first button,#first code,#first [contenteditable]')].every(n => n.checkVisibility()) && document.querySelector('#link').textContent==='source'`));
  await ev(`document.querySelector('#second').textContent = 'Replacement from the site'`);
  await waitFor(() => ev(`document.querySelector('#second .duet-inner')?.textContent === '译-Replacement from the site'`), 'live DOM replacement');
  await ev(`document.querySelector('#second').firstChild.appendData(' plus a streamed suffix')`);
  await waitFor(() => ev(`document.querySelector('#second .duet-inner')?.textContent === '译-Replacement from the site plus a streamed suffix'`), 'streamed update');
  await message('stop');
  assert.equal(await ev('document.querySelector("#second").textContent'), 'Replacement from the site plus a streamed suffix');
  assert.equal(await ev('document.querySelectorAll(".duet-wrapper").length'), 0);
  console.log('PASS translation-only controls, dynamic replacement, restoration');
  await page.send('Page.bringToFront');
  await ev(`document.querySelector('#input').focus()`);
  const type = text => page.send('Input.insertText', { text });
  const spaces = async () => { for (let i = 0; i < 3; i++) await type(' '); };
  const before = await count();
  await type('Slow edit'); await spaces();
  await waitFor(() => sent.includes('Slow edit'), 'trusted triple space');
  await type('new words');
  await ev(`document.querySelector('#next').focus()`);
  await waitFor(() => ev(`document.querySelector('duet-ui').shadowRoot.querySelector('.toast-action').textContent.includes('复制')`), 'preserve changed input');
  assert.equal(await ev('document.querySelector("#input").value'), 'Slow edit   new words');
  assert.equal(await ev('document.activeElement.id'), 'next');
  await type('Replace unchanged'); await spaces();
  await waitFor(() => ev(`document.querySelector('#next').value === '译-Replace unchanged'`), 'input autofill');
  assert.equal(await count(), before);
  console.log('PASS real keyboard input, no focus theft, no draft overwrite, no persisted input');
  const selection = text => op(`chrome.tabs.sendMessage(${tab}, {type:'translateSelection',text:${JSON.stringify(text)}})`);
  const bubble = `document.querySelector('duet-ui').shadowRoot.querySelector('.bubble')`;
  await selection('Slow selection');
  await waitFor(() => sent.includes('Slow selection'), 'selection request');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
  await delay(400);
  assert(await ev(`${bubble}.hidden`));
  await selection('Slow older selection');
  await waitFor(() => sent.includes('Slow older selection'), 'first selection');
  await selection('Newer selection');
  await waitFor(() => ev(`${bubble}.querySelector('.bubble-body').textContent === '译-Newer selection'`), 'new selection');
  await delay(400);
  assert.equal(await ev(`${bubble}.querySelector('.bubble-body').textContent`), '译-Newer selection');
  assert.equal(await count(), before);
  console.log('PASS Escape, out-of-order selections, selection cache disabled by default');
  // Open the actual popup document in the inactive options tab. Its active-tab
  // query must still target the fixture, as it does from the toolbar.
  await op(`(() => { const f = document.createElement('iframe'); f.id = 'toolbar'; f.src = 'popup.html'; document.body.append(f); })()`);
  const popup = `document.querySelector('#toolbar').contentDocument`;
  await waitFor(() => op(`${popup}?.querySelector('#site')?.textContent === '127.0.0.1'`), 'toolbar active tab');
  const rule = async value => {
    await op(`${popup}.querySelector('[name=siteRule][value="${value}"]').click()`);
    await waitFor(() => op(`DUET.loadSettings().then(s => DUET.siteRule('127.0.0.1',s) === '${value}')`), `site: ${value}`);
  };
  await rule('always');
  await waitFor(async () => (await state()).done === 5, 'toolbar starts page');
  await rule('never');
  await waitFor(async () => !(await state()).active, 'toolbar stops page');
  await rule('manual'); await rule('default');
  await op(`document.querySelector('#toolbar').remove()`);
  console.log('PASS toolbar, website rule changes, page start/stop');
  await options.send('Page.bringToFront');
  const readCfg = expression => op(`DUET.loadSettings().then(s => ${expression})`);
  const edit = (selector, value) => op(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.focus(); field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true })); field.blur();
  })()`);
  const secretField = '[data-key="engines.openai.apiKey"]';
  await edit(secretField, 'fixture-only');
  await waitFor(() => readCfg('!!s.engines.openai.apiKey'), 'save fixture on local endpoint');
  const requestCount = sent.length;
  await op(`document.querySelector('[data-preset="1"]').click()`);
  await waitFor(() => readCfg('s.engines.openai.baseUrl.includes("deepseek") && !s.engines.openai.apiKey'), 'isolate preset credential');
  assert.equal(await op(`document.querySelector('${secretField}').value.length`), 0);
  await edit('#address', origin + '/v1');
  assert.equal(await op(`document.querySelector('#testBtn').disabled`), true);
  assert.equal(await readCfg('s.engines.openai.baseUrl.includes("deepseek")'), true);
  await op(`document.querySelector('#applyAddress').click()`);
  await waitFor(() => readCfg('s.engines.openai.model === "offline" && !!s.engines.openai.apiKey'), 'restore local endpoint profile');
  assert.equal(sent.length, requestCount);
  await op(`window.confirm = () => true; document.querySelector('#resetBtn').click()`);
  await waitFor(() => readCfg('s.engine === "microsoft" && !JSON.stringify(s).includes("fixture-only")'), 'reset all profiles');
  console.log('PASS settings form, provider switch, manual URL confirmation and credential reset');
  assert.deepEqual(exceptions, []);
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    await command?.('Browser.close').catch(() => {});
    socket.close();
  }
  if (browser?.pid && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    const kill = setTimeout(() => browser.kill(), 4000);
    await exited;
    clearTimeout(kill);
  }
  server.close(); server.closeAllConnections();
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
