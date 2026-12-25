const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function text(value) {
  return {
    nodeType: 3, writes: 0,
    get data() { return value; },
    set data(v) { this.writes++; value = v; },
    get nextSibling() {
      const list = this.parentNode.childNodes;
      return list[list.indexOf(this) + 1] || null;
    },
  };
}

function el(name, attrs = {}, ...children) {
  const e = {
    nodeType: 1, localName: name, childNodes: [], isConnected: true,
    className: attrs.class || '', hidden: 'hidden' in attrs,
    display: ['p', 'div', 'pre'].includes(name) ? 'block' : 'inline',
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); },
    getAttribute: (k) => attrs[k] ?? null,
    hasAttribute: (k) => k in attrs,
    setAttribute(k, v) { attrs[k] = v; },
    addEventListener(k, fn) { this[k] = fn; },
    insertBefore(n, before) {
      n.parentNode = n.parentElement = this;
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
      return n;
    },
    appendChild(n) { return this.insertBefore(n, null); },
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? text(n) : n); },
    replaceChildren(...nodes) {
      for (const n of this.childNodes) n.parentNode = n.parentElement = null;
      this.childNodes = [];
      this.append(...nodes);
    },
  };
  e.classList = {
    contains: (s) => e.className.split(' ').includes(s),
    add(s) { e.className += ` ${s}`; },
  };
  e.append(...children);
  return e;
}

const ctx = {
  document: { createElement: el },
  getComputedStyle: (e) => ({ display: e.display, whiteSpace: 'normal', ...e.style }),
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/content/dom.js'), 'utf8'), ctx);
const dom = ctx.DuetDOM;
function scan(root) {
  const out = [];
  dom.collect(root, out, new WeakMap());
  return out;
}
const read = (c) => dom.unitText(c.el ? [c.el] : c.nodes, c.el || c.parent);
function translate(c) {
  const u = { ...c, text: read(c), status: 'done', translation: '译文\n第二行' };
  assert.ok(dom.ensureWrapper(u));
  dom.renderTranslation(u, u.translation, { targetLang: 'zh', displayMode: 'translation' });
  return u;
}

test('hover, paragraphs and loose runs exclude protected descendants and scan roots', () => {
  for (const loose of [false, true]) {
    const skipped = [
      ...['', 'TRUE', 'plaintext-only'].map((contenteditable) => el('span', { contenteditable })),
      el('span', { translate: 'NO' }), el('span', { class: 'notranslate' }), el('span', { hidden: '' }),
      el('span', { role: 'textbox' }), el('span', { 'aria-hidden': 'true' }),
      Object.assign(el('span'), { display: 'none' }), Object.assign(el('span'), { style: { visibility: 'hidden' } }),
      ...['code', 'kbd', 'input', 'textarea', 'button', 'select', 'svg', 'duet-ui'].map((name) => el(name)),
    ];
    for (const region of skipped) {
      const child = el('b', {}, 'private');
      region.append(child);
      assert.ok(dom.inSkippedRegion(child));
      assert.equal(scan(child).length, 0);
      assert.equal(dom.textOf([child.childNodes[0]], false, false), '');
    }
    const link = el('a', {}, 'link');
    const root = el('div', {}, 'Read ', link, ...skipped, el('br'), 'now');
    if (loose) root.append(el('p', {}, 'next'));
    const [c] = scan(root);
    assert.equal(!!c.nodes, loose);
    assert.equal(read(c), 'Read link\nnow');
    assert.equal(dom.textOf(c.nodes || [root], false, true), 'Read link\nnow');
    const u = translate(c);
    assert.equal(read(scan(root)[0]), u.text);
    for (const region of skipped) assert.equal(region.children[0].childNodes[0].data, 'private');
    assert.equal(link.childNodes[0].data, 'link');
  }
});

test('only prose changes, repeated scans are stable and website writes win, including empty strings', () => {
  const a = text('original '), b = text('bold'), tail = text(' ending');
  const image = el('img'), link = el('a', {}, 'visit'), control = el('span', { tabindex: '0' }, 'click');
  const strong = el('strong', {}, b, image, link, control);
  const root = el('p', { role: 'main' }, a, strong, tail);
  const u = translate({ el: root });
  assert.equal(a.writes, 1);
  assert.equal(b.writes, 1);
  assert.equal(read(u), 'original boldvisitclick ending');
  assert.equal(strong.className, '');
  assert.deepEqual(strong.children, [image, link, control]);
  assert.equal(control.childNodes[0].writes, 0);
  dom.hideOriginal(u);
  assert.equal(a.writes, 1);
  a.data = 'updated ';
  b.data = '';
  assert.equal(read(u), 'updated visitclick ending');
  dom.showOriginal(u);
  assert.equal(a.data, 'updated ');
  assert.equal(b.data, '');
  assert.equal(tail.data, ' ending');
  assert.equal(u.hidden, null);
});

test('same-text replacement refreshes hidden nodes and restores detached originals', () => {
  const old = text('example'), fresh = text('example');
  const span = el('span', {}, old);
  const u = translate({ el: el('p', {}, span) });
  span.replaceChildren(fresh);
  dom.hideOriginal(u);
  assert.equal(old.data, 'example');
  assert.equal(fresh.writes, 1);
  span.setAttribute('contenteditable', 'true');
  dom.hideOriginal(u);
  assert.equal(fresh.data, 'example');
  assert.equal(read(u), '');
});

test('hidden prose keeps two inline links in one paragraph while a menu stays split', () => {
  const root = el('p', {}, 'See ', el('a', {}, 'one'), ' and ', el('a', {}, 'two'));
  const u = translate(scan(root)[0]);
  assert.deepEqual(scan(root).map(read), ['See one and two']);
  dom.renderTranslation(u, u.translation, { targetLang: 'zh', displayMode: 'bilingual' });
  assert.equal(root.childNodes[0].data, 'See ');
  const menu = el('div', {}, el('a', {}, 'one'), ' ', el('a', {}, 'two'));
  const links = scan(menu);
  assert.deepEqual(links.map(read), ['one', 'two']);
  translate(links[0]);
  assert.equal(menu.children[0].childNodes[0].writes, 0);
});

test('run wrapper stays outside source, retry passes the unit and detached runs are rejected', () => {
  const p = el('p', {}, 'next');
  const root = el('div', {}, 'first', p);
  const u = translate(scan(root)[0]);
  assert.equal(root.childNodes[1], u.wrapper);
  assert.equal(dom.ensureWrapper(u), u.wrapper);
  assert.equal(dom.isOurs(u.wrapper), true);
  assert.equal(dom.textOf([u.wrapper], true, false), '');
  assert.equal(u.wrapper.children[0].children[0].localName, 'br');
  assert.deepEqual(scan(root).map(read), ['first', 'next']);
  dom.renderLoading(u);
  assert.equal(root.childNodes[0].data, 'first');
  let retry;
  dom.renderError(u, 'error', (unit) => { retry = unit; });
  u.wrapper.children[0].click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(retry, u);
  root.replaceChildren(p);
  assert.equal(dom.isConnectedUnit(u), false);
  assert.equal(dom.ensureWrapper(u), null);
});
