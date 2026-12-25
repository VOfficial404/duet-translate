((bg) => {
  const encoder = new TextEncoder();
  let opening;
  let generation = 0;

  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('duet-cache', 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        // Version 1 keys contain raw paragraphs and cannot be safely reused.
        if (db.objectStoreNames.contains('t')) db.deleteObjectStore('t');
        db.createObjectStore('t').createIndex('created', 'created');
        db.createObjectStore('meta');
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    }).catch((error) => { opening = null; throw error; });
    return opening;
  }

  async function key(identity, text) {
    const bytes = encoder.encode(JSON.stringify([identity, text]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
  }

  function policy(settings, msg, epoch) {
    if (msg.noCache || msg.testSettings !== undefined || msg.kind === 'input' ||
        (msg.kind === 'selection' && settings.cacheSelection !== true)) return null;
    const max = Number(settings.cacheMaxMB ?? 50) * 1024 * 1024;
    const ttl = Number(settings.cacheDays ?? 30) * 86400000;
    return max > 0 && ttl > 0 && Number.isFinite(max + ttl) ? { max, ttl, epoch } : null;
  }

  async function transaction(epoch, run) {
    const db = await database();
    // No yield between the epoch check and queuing this transaction. Older
    // transactions already queued will finish before the clear transaction.
    if (epoch != null && epoch !== generation) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['t', 'meta'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('缓存操作失败'));
      run(tx.objectStore('t'), tx.objectStore('meta'));
    });
  }

  // Maintain the byte total atomically, walking only the oldest records until
  // both the lifetime and the size requirements hold.
  async function access(items, { max, ttl, epoch }, write) {
    const hits = new Map();
    try {
      await transaction(epoch, (store, meta) => {
        const now = Date.now();
        let delta = 0;
        for (const item of items) {
          const { key, value } = item;
          const bytes = write ? 2 * key.length + encoder.encode(value).length + 32 : 0;
          if (bytes > max) continue;
          const req = store.get(key);
          req.onsuccess = () => {
            const old = req.result;
            if (write) {
              if (item.controller.signal.aborted) return;
              delta += bytes - (old?.bytes || 0);
              store.put({ value, bytes, created: now }, key);
            } else if (old && old.created > now - ttl) hits.set(key, old.value);
          };
        }
        // The preceding get callbacks have queued all puts before opening the cursor.
        const total = meta.get('bytes');
        total.onsuccess = () => {
          let bytes = (total.result || 0) + delta;
          const scan = store.index('created').openCursor();
          scan.onsuccess = () => {
            const cursor = scan.result;
            if (cursor && (bytes > max || cursor.value.created <= now - ttl)) {
              bytes -= cursor.value.bytes;
              hits.delete(cursor.primaryKey);
              cursor.delete();
              cursor.continue();
            } else if (bytes !== total.result) meta.put(bytes, 'bytes');
          };
        };
      });
    } catch { hits.clear(); } // Storage failures must not prevent translation.
    return hits;
  }

  function clear() {
    generation++;
    return transaction(null, (store, meta) => {
      store.clear();
      meta.clear();
    });
  }

  bg.cache = { key, policy, access, clear, get generation() { return generation; } };
})(DUET_BG);
