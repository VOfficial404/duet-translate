/* Page DOM only. Unit ownership, observation and scheduling live in content.js. */
var DuetDOM = (() => {
  const SKIP = new Set([
    'script', 'style', 'noscript', 'template', 'code', 'pre', 'textarea', 'input', 'select', 'option', 'button',
    'optgroup', 'datalist', 'output', 'meter', 'progress', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe',
    'object', 'embed', 'kbd', 'samp', 'var', 'img', 'picture', 'head', 'title', 'meta', 'link', 'duet-ui',
  ]);
  const CONTROL = /\b(button|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|slider|spinbutton|menuitem|tab|treeitem)\b/i;
  const isOurs = (n) => n?.nodeType === 1 && (n.localName === 'duet-ui' || n.classList.contains('duet-wrapper'));

  function skipEl(el) {
    if (SKIP.has(el.localName) || isOurs(el) || el.hidden || el.isContentEditable || el.classList.contains('notranslate')) return true;
    const editable = el.getAttribute('contenteditable');
    if ((editable != null && /^(true|plaintext-only|)$/i.test(editable)) || /^no$/i.test(el.getAttribute('translate')) ||
        /^true$/i.test(el.getAttribute('aria-hidden')) || CONTROL.test(el.getAttribute('role'))) return true;
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
      style.contentVisibility === 'hidden' || style.opacity === '0' ||
      (style.display !== 'contents' && el.checkVisibility && !el.checkVisibility());
  }

  function inSkippedRegion(el) {
    for (let p = el; p; p = p.parentElement) if (skipEl(p)) return true;
    return false;
  }

  function isInlineTree(el, memo) {
    if (memo.has(el)) return memo.get(el);
    let inline = isOurs(el) || el.localName === 'br';
    if (!inline) {
      const display = getComputedStyle(el).display;
      inline = display === 'none' || ((display.startsWith('inline') || display === 'contents') &&
        (skipEl(el) || [...el.children].every((c) => isInlineTree(c, memo))));
    }
    memo.set(el, inline);
    return inline;
  }

  // A nonempty marker distinguishes our write from a site intentionally clearing a node.
  const MARK = '\u2060';
  const hidden = new WeakMap();
  function source(n) {
    const entry = hidden.get(n);
    // Streaming sites often appendData() to an existing text node. Recover the
    // original prefix without replacing a new value written by the site.
    return entry && n.data.includes(MARK) ? n.data.replace(MARK, () => entry.data) : n.data;
  }

  function collect(root, out, memo) {
    if (inSkippedRegion(root)) return;
    function visit(el) {
      const items = [...el.children];
      if (items.every((c) => isInlineTree(c, memo))) {
        const links = items.filter((c) => c.localName !== 'br' && !skipEl(c));
        const loose = [...el.childNodes].some((n) => n.nodeType === 3 && source(n).trim().length > 1);
        if (!loose && links.length >= 2 && links.every((c) => c.localName === 'a')) {
          for (const link of links) out.push({ el: link });
        } else out.push({ el });
        return;
      }
      let run = [];
      const flush = () => {
        if (run.length) out.push({ parent: el, nodes: run });
        run = [];
      };
      for (const n of el.childNodes) {
        if (n.nodeType === 3) run.push(n);
        else if (n.nodeType === 1 && !isOurs(n)) {
          if (!isInlineTree(n, memo)) {
            flush();
            if (!skipEl(n)) visit(n);
          } else if (!skipEl(n)) run.push(n);
        }
      }
      flush();
    }
    visit(root);
  }

  // Check ancestors even for a loose text node or a scan starting inside an excluded subtree.
  function walk(nodes, onText, onBreak, protect = false) {
    const excluded = (el) => skipEl(el) || (protect && (['a', 'label', 'summary'].includes(el.localName) ||
      el.hasAttribute('tabindex') || el.hasAttribute('onclick') || el.onclick || /^link$/i.test(el.getAttribute('role')) ||
      getComputedStyle(el).cursor === 'pointer'));
    function visit(n) {
      if (n.nodeType === 3) onText(n);
      else if (n.nodeType === 1 && !excluded(n)) {
        if (n.localName === 'br') onBreak?.();
        else for (const child of n.childNodes) visit(child);
      }
    }
    let parent, blocked;
    for (const n of nodes) {
      if (parent !== n.parentElement) {
        parent = n.parentElement;
        blocked = false;
        for (let p = parent; p; p = p.parentElement) {
          if (excluded(p)) { blocked = true; break; }
        }
      }
      if (!blocked) visit(n);
    }
  }

  function textOf(nodes, keepNewlines, skipCode) {
    // Code is excluded for both prose scoring and translation, including at run roots.
    let s = '';
    walk(nodes, (n) => {
      const data = source(n);
      s += keepNewlines ? data : data.replace(/\s+/g, ' ');
    }, () => { s += '\n'; });
    return s;
  }

  function unitText(nodes, container) {
    const ws = getComputedStyle(container).whiteSpace;
    const raw = textOf(nodes, ws.startsWith('pre') || ws === 'break-spaces', true);
    return raw.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function isConnectedUnit(u) {
    if (u.el) return u.el.isConnected;
    return u.parent.isConnected && u.nodes.every((n) => n.parentNode === u.parent);
  }

  function ensureWrapper(u) {
    const parent = u.el || u.parent;
    if (!isConnectedUnit(u) || inSkippedRegion(parent)) return null;
    if (u.wrapper?.parentNode === parent) return u.wrapper;
    const w = document.createElement('font');
    w.className = 'duet-wrapper notranslate';
    w.setAttribute('translate', 'no');
    if (u.el) parent.appendChild(w);
    else parent.insertBefore(w, u.nodes[u.nodes.length - 1].nextSibling);
    u.wrapper = w;
    return w;
  }

  function restore(entry) {
    const { node } = entry;
    if (hidden.get(node) !== entry) return;
    const text = source(node);
    hidden.delete(node);
    if (text !== node.data) node.data = text;
  }

  function showOriginal(u) {
    if (!u.hidden) return;
    for (const entry of u.hidden) restore(entry);
    u.hidden = null;
  }

  function hideOriginal(u) {
    if (u.status !== 'done' || !u.translation || !isConnectedUnit(u)) return;
    const nodes = u.el ? [u.el] : u.nodes;
    if (unitText(nodes, u.el || u.parent) !== u.text) { showOriginal(u); return; }
    // Finish style reads before writing. Keep unchanged entries on rescans to avoid a mutation loop.
    const safe = new Set();
    walk(nodes, (n) => { if (source(n).trim()) safe.add(n); }, null, true);
    const entries = [];
    for (const entry of u.hidden || []) {
      const n = entry.node;
      if (hidden.get(n) !== entry) continue;
      if (n.data === MARK && safe.delete(n)) entries.push(entry);
      else restore(entry);
    }
    for (const node of safe) {
      if (hidden.has(node) || node.data === MARK) continue;
      const entry = { node, data: node.data };
      hidden.set(node, entry);
      entries.push(entry);
      node.data = MARK;
    }
    u.hidden = entries.length ? entries : null;
  }

  function resetWrapper(u) {
    const w = u.wrapper;
    w.className = 'duet-wrapper notranslate';
    return w;
  }

  function renderLoading(u) {
    showOriginal(u);
    const spin = document.createElement('font');
    spin.className = 'duet-loading';
    resetWrapper(u).replaceChildren(spin);
  }

  function renderTranslation(u, translatedText, settings) {
    const w = resetWrapper(u);
    w.lang = settings.targetLang;
    const inner = document.createElement('font');
    inner.className = 'duet-inner';
    translatedText.split('\n').forEach((line, i) => {
      if (i) inner.append(document.createElement('br'));
      inner.append(line);
    });
    if ((u.el && /^h[1-6]$/.test(u.el.localName)) || u.text.length >= 30 || u.text.includes('\n')) {
      w.classList.add('duet-block');
      w.replaceChildren(inner);
    } else w.replaceChildren(' ', inner);
    if (settings.displayMode === 'translation') hideOriginal(u);
    else showOriginal(u);
  }

  function renderError(u, message, onRetry) {
    showOriginal(u);
    const btn = document.createElement('font');
    btn.className = 'duet-error';
    btn.title = `${message}\n点击重试`;
    btn.textContent = '翻译失败，点击重试';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onRetry(u);
    }, true);
    resetWrapper(u).replaceChildren(' ', btn);
  }

  return { isOurs, inSkippedRegion, isInlineTree, collect, unitText, textOf, isConnectedUnit,
    ensureWrapper, renderLoading, renderTranslation, renderError, hideOriginal, showOriginal };
})();
