((bg) => {
  const sessions = new Map();
  const flights = new Map();
  const queues = new Map();

  function limited({ id, cfg }, signal, run) {
    bg.check(signal);
    if (!queues.has(id)) queues.set(id, { active: 0, waiting: new Set() });
    const queue = queues.get(id);
    const max = Math.max(1, Math.floor(Number(cfg.concurrency) || 1));
    return new Promise((resolve, reject) => {
      function abort() {
        queue.waiting.delete(start);
        reject(bg.cancelled());
        drain();
      }
      function start() {
        if (queue.active >= max) return false;
        queue.waiting.delete(start);
        signal.removeEventListener('abort', abort);
        queue.active++;
        run().then(resolve, reject).finally(() => {
          queue.active--;
          drain();
        });
        return true;
      }
      function drain() {
        for (const next of queue.waiting) if (!next()) break;
      }
      signal.addEventListener('abort', abort, { once: true });
      queue.waiting.add(start);
      drain();
    });
  }

  function finish(item, value, error) {
    if (flights.get(item.id) === item) flights.delete(item.id);
    if (error) item.reject(error);
    else item.resolve(value);
  }

  const live = (item) => !item.controller.signal.aborted;

  async function execute(ctx, items, policy) {
    // A batch owns one HTTP request. Abort it only after its last live text leaves.
    const batch = new AbortController();
    const checkBatch = () => {
      if (!items.some(live)) batch.abort();
    };
    for (const item of items) item.controller.signal.addEventListener('abort', checkBatch);
    try {
      const { sent, results } = await limited(ctx, batch.signal, async () => {
        const sent = items.filter(live);
        const results = await bg.translate(ctx, sent.map((item) => item.text), batch.signal);
        return { sent, results };
      });
      if (!results) {
        // Re-enter the queue after releasing the original slot, even at concurrency 1.
        await Promise.all(sent.filter(live).map((item) => execute(ctx, [item], policy)));
        return;
      }
      sent.forEach((item, i) => { item.value = results[i]; });
      if (policy && sent.some(live)) await bg.cache.access(sent.filter(live), policy, true);
      for (const item of sent) finish(item, item.value);
    } catch (error) {
      for (const item of items) finish(item, null, error);
    } finally {
      for (const item of items) item.controller.signal.removeEventListener('abort', checkBatch);
    }
  }

  async function dispatch(ctx, items, policy) {
    try {
      if (policy) {
        await Promise.all(items.map(async (item) => { item.key = await bg.cache.key(ctx.identity, item.text); }));
        const hits = await bg.cache.access(items.filter(live), policy, false);
        for (const item of items) if (hits.has(item.key)) finish(item, hits.get(item.key));
        items = items.filter((item) => !hits.has(item.key));
      }
      for (const group of bg.batches(items.filter(live), ctx)) void execute(ctx, group, policy);
    } catch (error) {
      for (const item of items) finish(item, null, error);
    }
  }

  function subscribe(ctx, texts, policy, epoch, owned) {
    const fresh = [];
    const promises = texts.map((text) => {
      // Keep private/test calls separate from calls eligible for persistence.
      const id = JSON.stringify([epoch, !!policy, ctx.identity, text]);
      let item = flights.get(id);
      if (!item) {
        item = { id, text, users: 0, controller: new AbortController() };
        item.promise = new Promise((resolve, reject) => Object.assign(item, { resolve, reject }));
        flights.set(id, item);
        fresh.push(item);
      }
      if (!owned.has(item)) {
        item.users++;
        owned.add(item);
      }
      return item.promise;
    });
    if (fresh.length) void dispatch(ctx, fresh, policy);
    return Promise.all(promises);
  }

  const sessionKey = (sender, id) => JSON.stringify([sender.tab?.id ?? null, id]);

  async function schedule(msg, sender, load) {
    if (!Array.isArray(msg.texts) || !msg.texts.every((text) => typeof text === 'string') ||
        typeof msg.to !== 'string' || !msg.to) throw new Error('翻译参数无效');
    const epoch = bg.cache.generation;
    const key = sessionKey(sender, msg.sessionId);
    if (!sessions.has(key)) sessions.set(key, new Set());
    const requests = sessions.get(key);
    const owned = new Set();
    const controller = new AbortController();
    requests.add(controller);
    const stopped = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(bg.cancelled()), { once: true });
    });
    try {
      const settings = await Promise.race([load(), stopped]);
      bg.check(controller.signal);
      const ctx = bg.context(settings, msg.engine || settings.engine, msg.to);
      const policy = bg.cache.policy(settings, msg, epoch);
      return await Promise.race([subscribe(ctx, msg.texts, policy, epoch, owned), stopped]);
    } finally {
      requests.delete(controller);
      if (!requests.size) sessions.delete(key);
      for (const item of owned) {
        if (--item.users === 0 && flights.get(item.id) === item) {
          item.controller.abort();
          finish(item, null, bg.cancelled());
        }
      }
    }
  }

  function cancel(sender, id) {
    if (typeof id !== 'string') return;
    for (const controller of sessions.get(sessionKey(sender, id)) || []) controller.abort();
  }
  Object.assign(bg, { schedule, cancel });
})(DUET_BG);
