((bg) => {
  const msLang = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };
  const json = (url, body, signal, headers = {}) => bg.request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, signal);

  async function microsoft({ to }, texts, signal) {
    const lang = encodeURIComponent(msLang[to] || to);
    const data = await json(`https://edge.microsoft.com/translate/translatetext?from=&to=${lang}&isEnterpriseClient=false`, texts, signal);
    if (!Array.isArray(data) || data.length !== texts.length) {
      if (texts.length > 1) return null;
      throw invalid();
    }
    return data.map((d) => d?.translations?.[0]?.text);
  }

  async function google({ to }, [text], signal) {
    const data = await bg.request('https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=' + encodeURIComponent(to), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ q: text }),
    }, signal);
    if (!Array.isArray(data?.[0])) throw invalid();
    return [data[0].map((seg) => seg?.[0] || '').join('')];
  }

  async function openai({ cfg, system, temperature }, user, signal) {
    const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
    const data = await json(`${cfg.baseUrl}/chat/completions`, {
      model: cfg.model, temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, signal, headers);
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length') throw invalid();
    return choice?.message?.content;
  }

  async function claude({ cfg, system, temperature }, user, signal) {
    const data = await json(`${cfg.baseUrl}/v1/messages`, {
      model: cfg.model, max_tokens: 8192, system, temperature, messages: [{ role: 'user', content: user }],
    }, signal, {
      'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true',
    });
    if (!Array.isArray(data?.content) || data.stop_reason === 'max_tokens') throw invalid();
    return data.content.filter((b) => b?.type === 'text').map((b) => b.text).join('');
  }

  async function gemini({ cfg, system, temperature }, user, signal) {
    const data = await json(`${cfg.baseUrl}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: temperature == null ? undefined : { temperature },
    }, signal, { 'x-goog-api-key': cfg.apiKey });
    const candidate = data?.candidates?.[0];
    if (!Array.isArray(candidate?.content?.parts) || candidate.finishReason === 'MAX_TOKENS') throw invalid();
    return candidate.content.parts.filter((p) => p && !p.thought).map((p) => p.text || '').join('');
  }

  const providers = { microsoft, google, openai, claude, gemini };
  const invalid = () => new Error('翻译服务返回的结果为空或格式错误');

  function endpoint(value) {
    let url;
    try { url = new URL(value.trim()); } catch { throw new Error('接口地址无效'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || /[?#]/.test(url.href)) throw new Error('接口地址无效');
    return url.href.replace(/\/+$/, '');
  }

  function checkKey(before, after) {
    const key = after?.apiKey?.trim();
    if (!key || !before) return;
    const address = endpoint(after.baseUrl || before.baseUrl);
    const known = [[before.baseUrl, before], ...Object.entries(before.profiles || {})];
    if (known.some(([url, pair]) => pair.apiKey?.trim() === key && endpoint(url) !== address)) {
      throw new Error('接口地址已更改，请清除旧 API Key 或使用新密钥');
    }
  }

  function context(settings, id, to) {
    if (!Object.hasOwn(providers, id) || !settings.engines[id]) throw new Error('未知翻译服务');
    const { llm, name } = DUET.ENGINES[id];
    const problem = DUET.engineProblem(settings, id);
    if (problem) throw new Error(`${name} ${problem}，请在设置中填写`);
    const cfg = { ...settings.engines[id] };
    const ctx = { id, to, cfg, llm };
    if (llm) {
      cfg.baseUrl = endpoint(cfg.baseUrl);
      checkKey(cfg, cfg);
      ctx.system = (settings.systemPrompt?.trim() || DUET.DEFAULT_SYSTEM_PROMPT).replaceAll('{{to}}', DUET.langName(to));
      if (cfg.temperature !== '' && cfg.temperature != null) ctx.temperature = Number(cfg.temperature);
    }
    ctx.identity = JSON.stringify([id, to, cfg.baseUrl, cfg.model, ctx.system, ctx.temperature, cfg.apiKey]);
    return ctx;
  }

  async function translate(ctx, texts, signal) {
    const input = ctx.llm ? bg.userPrompt(texts, ctx.to) : texts;
    let results = await providers[ctx.id](ctx, input, signal);
    if (ctx.llm) {
      if (typeof results !== 'string') throw invalid();
      const output = results.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      results = texts.length === 1 ? [output] : bg.parseBatch(output, texts.length);
    }
    if (results?.some((text) => typeof text !== 'string' || !text.trim())) {
      if (texts.length > 1) return null;
      throw invalid();
    }
    return results;
  }
  Object.assign(bg, { context, translate, checkKey });
})(DUET_BG);
