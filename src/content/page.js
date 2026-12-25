/* Page ownership and incremental scans. Only roots changed by the site are reconciled. */
var DuetPage = (() => {
  const dom = DuetDOM;
  function topRoots(candidates) {
    const roots = [];
    for (const el of candidates) {
      let p = el.parentElement;
      while (p && !candidates.has(p)) p = p.parentElement;
      if (!p) roots.push(el);
    }
    return roots;
  }
  function create(ctx) {
    const { getSettings, update, toast } = ctx;
    const memo = DuetTasks.memoize(500);
    const units = new Set();
    const byKey = new WeakMap(), byTarget = new WeakMap(), byContainer = new WeakMap();
    const dirty = new Set(), detached = new Set();
    let active = false, queue = null, io = null, mo = null, bodyObserver = null, rescanTimer = 0;
    let lastError = '';
    const stats = () => queue?.stats() || { pending: 0, done: 0, failed: 0 };
    const container = u => u.el || u.parent;
    const read = u => dom.unitText(u.el ? [u.el] : u.nodes, container(u));
    function wrapper(u) {
      const w = dom.ensureWrapper(u);
      if (w) byTarget.set(w, u);
      return w;
    }
    function destroy(u) {
      if (u.dead) return;
      queue?.drop(u);
      u.dead = true;
      dom.showOriginal(u);
      if (u.observed) { io?.unobserve(u.observed); byTarget.delete(u.observed); }
      if (u.wrapper) { byTarget.delete(u.wrapper); u.wrapper.remove(); }
      units.delete(u);
      byContainer.get(container(u))?.delete(u);
      if (byKey.get(u.key) === u) byKey.delete(u.key);
    }
    function isCurrent(u) {
      if (dom.isConnectedUnit(u) && u.wrapper?.parentNode === container(u) && read(u) === u.text) return true;
      const parent = container(u);
      destroy(u);
      if (active && parent.isConnected) mark(parent);
      return false;
    }
    function retryFailed() {
      lastError = '';
      for (const u of units) if (u.status === 'error' && isCurrent(u)) queue.enqueue(u);
    }
    function getQueue() {
      return queue ??= DuetTasks.create({
        settings: getSettings(), memo, update, isCurrent,
        loading(u) {
          if (wrapper(u)) dom.renderLoading(u);
          else destroy(u);
        },
        finish(u, text) {
          u.translation = text;
          if (text) dom.renderTranslation(u, text, getSettings());
          else u.wrapper?.replaceChildren();
          if (!stats().failed) lastError = '';
        },
        failure(u, error) {
          dom.renderError(u, error, () => { if (isCurrent(u)) queue?.enqueue(u); });
        },
        report(error) {
          lastError = error;
          toast(error, 'error', { label: '全部重试', run: retryFailed });
        },
      });
    }
    function register(c) {
      const key = c.el || c.nodes[0];
      const previous = byKey.get(key);
      const text = read(c);
      if (previous) {
        const sameNodes = c.el ? previous.el === c.el : previous.parent === c.parent &&
          previous.nodes.length === c.nodes.length && c.nodes.every((node, i) => previous.nodes[i] === node);
        if (sameNodes && previous.text === text && (!previous.wrapper || previous.wrapper.parentNode === container(c))) {
          if (getSettings().displayMode === 'translation' && previous.translation) dom.hideOriginal(previous);
          return previous;
        }
        destroy(previous);
      }
      if (!DuetLanguage.worthTranslating(text, text, getSettings().targetLang)) return null;
      const u = { ...c, key, text, status: null, hover: false, wrapper: null, hidden: null };
      let owners = byContainer.get(container(c));
      if (!owners) byContainer.set(container(c), owners = new Set());
      owners.add(u);
      units.add(u);
      byKey.set(key, u);
      return u;
    }
    function under(root, action) {
      const visit = el => byContainer.get(el)?.forEach(action);
      visit(root);
      for (const el of root.querySelectorAll('*')) visit(el);
    }
    function scan(root, memoMap, reconcile) {
      const out = [];
      dom.collect(root, out, memoMap);
      if (reconcile) {
        const keys = new Set(out.map(c => c.el || c.nodes[0]));
        under(root, u => { if (!keys.has(u.key)) destroy(u); });
      }
      for (const c of out) {
        const u = register(c);
        if (!u || u.status || u.observed) continue;
        const target = u.el || wrapper(u);
        if (!target) { destroy(u); continue; }
        u.observed = target;
        byTarget.set(target, u);
        io.observe(target);
      }
    }
    function mark(el) {
      dirty.add(el);
      if (!rescanTimer) rescanTimer = setTimeout(rescan, 160);
    }
    function onMutations(records) {
      for (const r of records) {
        const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (!el || el.closest('.duet-wrapper, duet-ui')) continue;
        if (r.type === 'childList') {
          let changed = false;
          for (const n of r.removedNodes) {
            if (dom.isOurs(n)) {
              if (byTarget.has(n)) changed = true;
            } else {
              changed = true;
              if (n.nodeType === 1) detached.add(n);
            }
          }
          if (!changed && ![...r.addedNodes].some(n => !dom.isOurs(n))) continue;
        }
        mark(r.type === 'attributes' && el !== document.body ? el.parentElement || el : el);
      }
    }
    function rescan() {
      rescanTimer = 0;
      if (!active) return;
      for (const root of detached) {
        if (!root.isConnected) under(root, u => { if (!dom.isConnectedUnit(u)) destroy(u); });
      }
      detached.clear();
      const memoMap = new WeakMap();
      const candidates = new Set();
      for (let el of dirty) {
        if (!el.isConnected || !document.body?.contains(el)) continue;
        while (el !== document.body && el.parentElement && dom.isInlineTree(el, memoMap)) el = el.parentElement;
        candidates.add(el);
      }
      dirty.clear();
      for (const root of topRoots(candidates)) scan(root, memoMap, true);
    }
    function start() {
      if (active || !document.body) return;
      active = true;
      const observer = new IntersectionObserver(entries => {
        if (observer !== io) return;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const u = byTarget.get(e.target);
          observer.unobserve(e.target);
          if (u && u.observed === e.target && !u.dead) {
            u.observed = null;
            getQueue().enqueue(u);
          }
        }
      }, { rootMargin: '600px 0px 600px 0px' });
      io = observer;
      scan(document.body, new WeakMap(), units.size > 0);
      const body = document.body;
      mo = new MutationObserver(onMutations);
      mo.observe(body, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['hidden', 'translate', 'aria-hidden', 'contenteditable', 'role', 'class', 'style'] });
      bodyObserver = new MutationObserver(() => {
        if (active && document.body && body !== document.body) { stop(); start(); }
      });
      bodyObserver.observe(document.documentElement, { childList: true });
      update();
    }
    function stop() {
      active = false;
      queue?.dispose();
      queue = null;
      io?.disconnect();
      mo?.disconnect();
      bodyObserver?.disconnect();
      io = mo = bodyObserver = null;
      clearTimeout(rescanTimer);
      rescanTimer = 0;
      dirty.clear();
      detached.clear();
      for (const u of units) destroy(u);
      lastError = '';
      toast('');
      update();
    }
    function hover(target) {
      if (!target?.isConnected || target.nodeType !== 1 || target.localName === 'duet-ui') return;
      const w = target.closest('.duet-wrapper');
      if (w) { const u = byTarget.get(w); if (u) destroy(u); return; }
      if (dom.inSkippedRegion(target)) return;
      const map = new WeakMap();
      let root = target;
      while (root.parentElement && root !== document.body && dom.isInlineTree(root, map)) root = root.parentElement;
      const out = [];
      dom.collect(root, out, map);
      let picks = out.filter(c => c.el ? c.el.contains(target) : c.nodes.some(n => n === target || n.contains(target)));
      if (!picks.length && out.length <= 3) picks = out;
      for (const c of picks) {
        const u = register(c);
        if (!u) continue;
        if (u.status) { destroy(u); continue; }
        if (u.observed) { io?.unobserve(u.observed); u.observed = null; }
        u.hover = true;
        getQueue().enqueue(u);
      }
    }
    function applyDisplayMode() {
      for (const u of units) getSettings().displayMode === 'translation' ? dom.hideOriginal(u) : dom.showOriginal(u);
    }
    return { start, stop, hover, retryFailed, applyDisplayMode, stats, isActive: () => active,
      error: () => lastError, clearCache: () => memo.clear() };
  }
  return { create, topRoots };
})();
