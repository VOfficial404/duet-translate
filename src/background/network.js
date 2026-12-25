/* Shared by classic Firefox scripts and the Chrome service worker. */
var DUET_BG = (() => {
  const cancelled = () => new Error('翻译已取消');
  function check(signal) {
    if (signal.aborted) throw cancelled();
  }

  function delay(ms, signal) {
    check(signal);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, ms);
      function abort() {
        clearTimeout(timer);
        reject(cancelled());
      }
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  const hints = {
    400: '请求参数有误', 401: 'API Key 无效', 403: '没有访问权限',
    404: '接口地址或模型名不存在', 429: '请求太频繁或额度已用完',
  };

  // Keep the deadline and cancellation active until the response body is read.
  async function request(url, init, signal, { timeout = 60000, retries = 2 } = {}) {
    for (let attempt = 0; ; attempt++) {
      check(signal);
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, timeout);
      let response, wait;
      try {
        response = await fetch(url, {
          ...init, redirect: 'error', credentials: 'omit', signal: controller.signal,
        });
        if (response.ok) return await response.json();
        response.body?.cancel().catch(() => {});
      } catch (error) {
        check(signal);
        if (error.name === 'SyntaxError') throw new Error('翻译服务返回的 JSON 无效');
        if (attempt >= retries) {
          throw new Error(controller.signal.aborted || error.name === 'TimeoutError' ? '请求超时' : '网络错误，请检查接口地址和连接');
        }
        wait = 800 * 2 ** attempt;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
      if (wait == null) {
        const { status } = response;
        if (attempt >= retries || (status !== 429 && status < 500)) {
          // Remote errors can echo secrets, prompts or the submitted text.
          throw new Error(`${hints[status] || '翻译服务请求失败'}（HTTP ${status}）`);
        }
        const after = Number(response.headers?.get('retry-after'));
        wait = after > 0 ? Math.min(after, 20) * 1000 : 1000 * 2 ** attempt;
      }
      await delay(wait, signal);
    }
  }
  return { request, cancelled, check };
})();
