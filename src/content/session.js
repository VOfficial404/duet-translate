/* One independent work queue per page generation. No DOM references survive disposal. */
var DuetTasks = (() => {
  const id = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const abortError = () => new DOMException('翻译已取消', 'AbortError');
  function cancel(sessionId) {
    try { DuetAPI.runtime.sendMessage({ type: 'cancelTranslation', sessionId }).catch(() => {}); } catch { /* unloaded */ }
  }
  async function send(texts, to, kind, sessionId) {
    let res;
    try { res = await DuetAPI.runtime.sendMessage({ type: 'translate', texts, to, kind, sessionId }); }
    catch (err) {
      throw new Error(/context invalidated/i.test(err.message) ? '扩展已更新，请刷新页面' : err.message);
    }
    if (!res?.ok) throw new Error(res?.error || '翻译失败');
    if (!Array.isArray(res.data) || res.data.length !== texts.length) throw new Error('返回的译文段落数不匹配');
    return res.data;
  }

  // Keep the original whitespace at chunk boundaries. Never cut a surrogate pair.
  function splitText(text, limit) {
    limit = Math.max(2, Math.floor(limit) || 2000);
    const pieces = [];
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + limit);
      if (end < text.length) {
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        const window = text.slice(start, end);
        const last = re => { let cut = 0; for (const m of window.matchAll(re)) cut = m.index + m[0].length; return cut; };
        const sentence = last(/\n|[。！？!?]|\.(?=\s)/g);
        const cut = sentence >= limit / 2 ? sentence : last(/\s|[,，、；;]/g);
        if (cut >= limit / 2) end = start + cut;
      }
      const raw = text.slice(start, end);
      const trimmed = raw.trim();
      const from = raw.indexOf(trimmed);
      if (!trimmed) pieces.push({ text: '', before: raw, after: '' });
      else pieces.push({ text: trimmed, before: raw.slice(0, from), after: raw.slice(from + trimmed.length) });
      start = end;
    }
    return pieces;
  }

  function batches(items, cfg) {
    const size = Math.max(1, Math.floor(cfg.batchSize) || 1);
    const chars = Math.max(2, Math.floor(cfg.batchChars) || 2000);
    const out = [];
    let batch = [], n = 0;
    for (const item of items) {
      if (batch.length && (batch.length >= size || n + item.text.length > chars)) {
        out.push(batch);
        batch = [];
        n = 0;
      }
      batch.push(item);
      n += item.text.length;
    }
    if (batch.length) out.push(batch);
    return out;
  }

  function memoize(max = 500) {
    const data = new Map();
    let epoch = 0;
    return {
      get size() { return data.size; },
      get epoch() { return epoch; },
      get(key) {
        const value = data.get(key);
        if (value !== undefined) { data.delete(key); data.set(key, value); }
        return value;
      },
      set(key, value, expected) {
        if (expected !== epoch || key.length + value.length > 50000 || max < 1) return;
        data.delete(key);
        data.set(key, value);
        if (data.size > max) data.delete(data.keys().next().value);
      },
      clear() { epoch++; data.clear(); },
    };
  }

  function create({ settings, memo, loading, finish, failure, update, isCurrent, report }) {
    const sessionId = id();
    const to = settings.targetLang;
    const cfg = settings.engines[settings.engine];
    const queue = new Set();
    const stats = { pending: 0, done: 0, failed: 0 };
    const counters = { queued: 'pending', done: 'done', error: 'failed' };
    let timer = 0, disposed = false, inFlight = 0;
    function transition(u, state) {
      if (disposed || u.status === state) return;
      if (counters[u.status]) stats[counters[u.status]]--;
      if (counters[state]) stats[counters[state]]++;
      u.status = state;
      update();
    }
    function drop(u) {
      queue.delete(u);
      transition(u, null);
      u.dead = true;
    }
    function enqueue(u) {
      if (disposed || u.dead || (u.status && u.status !== 'error')) return;
      transition(u, 'queued');
      loading(u);
      queue.add(u);
      if (!timer) timer = setTimeout(flush, 40);
    }
    const valid = u => !disposed && !u.dead && u.status === 'queued' && isCurrent(u);
    function settle(u, result, error) {
      if (!valid(u)) return;
      if (error) {
        transition(u, 'error');
        failure(u, error);
      } else {
        const same = !result || result.replace(/\s+/g, '') === u.text.replace(/\s+/g, '');
        transition(u, same ? 'same' : 'done');
        finish(u, same ? null : result);
      }
    }
    async function flush() {
      timer = 0;
      if (disposed) return;
      const epoch = memo.epoch;
      const groups = new Map();
      for (const u of queue) {
        if (!valid(u)) continue;
        const hit = memo.get(u.text);
        if (hit !== undefined) { settle(u, hit); continue; }
        const list = groups.get(u.text) || [];
        list.push(u);
        groups.set(u.text, list);
      }
      queue.clear();
      const work = [];
      const distinct = [...groups];
      // Limit language detection too, especially for dense pages of short labels.
      for (let offset = 0; offset < distinct.length && !disposed; offset += 32) {
        await Promise.all(distinct.slice(offset, offset + 32).map(async ([text, units]) => {
          const same = await DuetLanguage.isInLanguage(text, to);
          if (disposed || !units.some(valid)) return;
          if (same) { units.forEach(u => settle(u, null)); return; }
          const parts = splitText(text, cfg.batchChars);
          const group = { text, units, parts, remaining: parts.filter(p => p.text).length, error: '' };
          for (const part of parts) if (part.text) work.push({ group, text: part.text, part });
        }));
      }
      if (disposed) return;
      const jobs = batches(work, cfg);
      let next = 0;
      async function worker() {
        while (!disposed && next < jobs.length) {
          const batch = jobs[next++].filter(item => !item.group.error && item.group.units.some(valid));
          if (!batch.length) continue;
          let data, error;
          const kind = batch.every(item => item.group.units.every(u => u.hover)) ? 'hover' : 'page';
          inFlight++;
          try { data = await send(batch.map(item => item.text), to, kind, sessionId); }
          catch (err) { error = err.message; }
          finally { inFlight--; }
          if (disposed) return;
          let notice = '';
          batch.forEach(({ group, part }, i) => {
            if (group.error || !group.units.some(valid)) return;
            const value = data?.[i];
            if (typeof value !== 'string' || !value.trim()) {
              group.error = notice = error || '翻译结果为空';
              group.units.forEach(u => settle(u, null, group.error));
              return;
            }
            part.translated = value.trim();
            if (--group.remaining) return;
            const full = group.parts.map(p => p.before + (p.translated || '') + p.after).join('');
            memo.set(group.text, full, epoch);
            group.units.forEach(u => settle(u, full));
          });
          if (notice && !disposed) report(notice);
        }
      }
      await Promise.all(Array.from({ length: Math.min(jobs.length, cfg.concurrency || 1, 12) }, worker));
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      queue.clear();
      if (inFlight) cancel(sessionId);
    }
    return { stats: () => ({ ...stats }), enqueue, drop, dispose };
  }

  // Selection and input requests use separate identities and never the page memo.
  function interactive(getSettings) {
    const active = new Map();
    function stop(sessionId) {
      if (active.delete(sessionId)) cancel(sessionId);
    }
    async function translate(text, to, kind, sessionId = id()) {
      const settings = getSettings();
      const cfg = settings.engines[settings.engine];
      const token = {};
      active.set(sessionId, token);
      const parts = splitText(text, cfg.batchChars);
      try {
        for (const batch of batches(parts.filter(p => p.text), cfg)) {
          if (active.get(sessionId) !== token) throw abortError();
          const data = await send(batch.map(p => p.text), to, kind, sessionId);
          if (active.get(sessionId) !== token) throw abortError();
          batch.forEach((p, i) => {
            if (typeof data[i] !== 'string' || !data[i].trim()) throw new Error('翻译结果为空');
            p.translated = data[i].trim();
          });
        }
        return parts.map(p => p.before + (p.translated || '') + p.after).join('');
      } finally {
        if (active.get(sessionId) === token) active.delete(sessionId);
      }
    }
    return { translate, cancel: stop, cancelAll() { for (const key of active.keys()) stop(key); } };
  }
  return { create, interactive, splitText, batches, memoize };
})();
