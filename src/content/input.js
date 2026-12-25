var DuetInput = (() => {
  function editableRoot(e) {
    const t = e.composedPath?.()[0] || e.target;
    if (t?.localName === 'textarea' || (t?.localName === 'input' && /^(text|search|)$/.test(t.type))) return t;
    let el = t?.nodeType === 1 ? t : t?.parentElement;
    if (!el?.isContentEditable) return null;
    while (el.parentElement?.isContentEditable) el = el.parentElement;
    if (el === document.body || el === document.documentElement) return null;
    return el;
  }

  function focused(el) {
    const root = el.getRootNode?.() || document;
    return el.isConnected && root.activeElement === el && document.hasFocus?.() !== false;
  }

  function offerCopy(ctx, result) {
    ctx.toast('已保留输入内容', 'info', {
      label: '复制译文',
      async run() {
        try {
          await navigator.clipboard.writeText(result);
          ctx.toast('已复制译文', 'info');
        } catch {
          ctx.toast(result, 'info');
        }
      },
    });
  }

  async function translateInput(ctx, el, state) {
    const field = el.localName === 'textarea' || el.localName === 'input';
    const read = () => field ? el.value : el.innerText;
    const original = read();
    const text = original.trimEnd();
    if (!text) return;
    // Only a single plain text node can be replaced without losing markup.
    const node = field ? null : el.firstChild;
    const plain = node?.nodeType === 3 && node === el.lastChild && node.data === original;
    const { inputTargetLang, engine } = ctx.getSettings();
    const id = `input-${Date.now()}-${Math.random()}`;
    const previous = state.request;
    const request = { id, changed: false };
    state.request = request;
    if (previous) {
      try { Promise.resolve(ctx.cancel(previous.id)).catch(() => {}); } catch {}
    }
    ctx.toast('正在翻译输入内容…', 'info');
    let result;
    try {
      result = await ctx.translate(text, inputTargetLang, 'input', id);
      if (state.request !== request) return;
      if (!result?.trim()) throw new Error('翻译结果为空');
      const settings = ctx.getSettings();
      if (request.changed || state.composing || !focused(el) || el.disabled || el.readOnly ||
          !settings.inputTranslate || settings.inputTargetLang !== inputTargetLang || settings.engine !== engine ||
          editableRoot({ target: el }) !== el || read() !== original ||
          (!field && (!plain || node !== el.firstChild || node !== el.lastChild || node.data !== original))) {
        offerCopy(ctx, result);
        return;
      }
      if (field) {
        const proto = el.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, result);
      } else {
        node.data = result;
      }
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      if (field) el.dispatchEvent(new Event('change', { bubbles: true }));
      ctx.toast('', 'hide');
    } catch (e) {
      if (state.request !== request) return;
      if (result?.trim()) offerCopy(ctx, result);
      else ctx.toast(`输入框翻译失败：${e?.message || e}`);
    } finally {
      if (state.request === request) state.request = null;
    }
  }

  function install(ctx) {
    const states = new WeakMap();
    function handle(e) {
      const el = editableRoot(e);
      if (!el) return;
      let state = states.get(el);
      if (!state) {
        state = { spaces: [], composing: false, request: null };
        states.set(el, state);
      }
      // Even an edit followed by undo, or blur followed by refocus, invalidates autofill.
      if (state.request) state.request.changed = true;
      if (e.type === 'beforeinput') return;
      if (e.type === 'compositionstart') state.composing = true;
      if (e.type === 'compositionend' || e.type === 'blur') state.composing = false;
      if (e.type !== 'input' || !e.isTrusted || state.composing || e.isComposing ||
          !ctx.getSettings().inputTranslate || (e.inputType && e.inputType !== 'insertText') ||
          (e.data !== ' ' && e.data !== '\u00a0') || !focused(el) || el.disabled || el.readOnly) {
        state.spaces = [];
        return;
      }
      const now = Date.now();
      state.spaces = state.spaces.filter((time) => now - time < 1000).concat(now);
      if (state.spaces.length === 3) {
        state.spaces = [];
        translateInput(ctx, el, state);
      }
    }
    for (const type of ['input', 'beforeinput', 'blur', 'compositionstart', 'compositionend']) {
      addEventListener(type, handle, true);
    }
  }

  return { install };
})();
