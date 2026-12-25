/* Firefox exposes Promise APIs on browser, Chromium MV3 on chrome. */
var DuetAPI = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;

/* Shared by the background worker, content scripts and extension pages. */
// eslint-disable-next-line no-var
var DUET = (() => {
  // [code, 中文名, English name (used in LLM prompts)]
  const LANGUAGES = [
    ['zh-CN', '简体中文', 'Simplified Chinese'],
    ['zh-TW', '繁體中文', 'Traditional Chinese'],
    ['en', 'English', 'English'],
    ['ja', '日本語', 'Japanese'],
    ['ko', '한국어', 'Korean'],
    ['fr', 'Français', 'French'],
    ['de', 'Deutsch', 'German'],
    ['es', 'Español', 'Spanish'],
    ['pt', 'Português', 'Portuguese'],
    ['it', 'Italiano', 'Italian'],
    ['ru', 'Русский', 'Russian'],
    ['ar', 'العربية', 'Arabic'],
    ['vi', 'Tiếng Việt', 'Vietnamese'],
    ['th', 'ไทย', 'Thai'],
    ['id', 'Bahasa Indonesia', 'Indonesian'],
    ['tr', 'Türkçe', 'Turkish'],
    ['uk', 'Українська', 'Ukrainian'],
    ['pl', 'Polski', 'Polish'],
    ['nl', 'Nederlands', 'Dutch'],
  ];

  const ENGINES = {
    microsoft: { name: '微软翻译', desc: '免费，无需配置，国内可用', llm: false },
    google: { name: '谷歌翻译', desc: '免费，无需配置，需能访问 Google', llm: false },
    openai: { name: 'OpenAI 兼容接口', desc: 'OpenAI / DeepSeek / 硅基流动 / OpenRouter / Ollama 等', llm: true },
    claude: { name: 'Claude', desc: 'Anthropic Messages API', llm: true },
    gemini: { name: 'Gemini', desc: 'Google Generative Language API', llm: true },
  };

  const OPENAI_PRESETS = [
    { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
    { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { name: '硅基流动 SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
    { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4.1-mini' },
    { name: '通义千问 DashScope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
    { name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    { name: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
  ];

  const STYLES = [
    ['none', '无样式'],
    ['underline', '下划线'],
    ['dashed', '虚线下划线'],
    ['wavy', '波浪线'],
    ['highlight', '背景高亮'],
    ['marker', '马克笔'],
    ['sideline', '左侧竖线'],
    ['dim', '弱化'],
    ['italic', '斜体'],
    ['blur', '模糊（悬停显示）'],
  ];

  const DEFAULT_SYSTEM_PROMPT = [
    'You are a professional, authentic machine translation engine.',
    'Translate the user-provided text into {{to}} the way a native {{to}} speaker would write it: fluent, natural and faithful to the original meaning and tone.',
    'Rules:',
    '- Output ONLY the translation. No explanations, notes, quotes or extra text.',
    '- Keep code, URLs, numbers, product names and proper nouns unchanged when that reads more naturally.',
    '- If a piece of text is already in {{to}}, output it unchanged.',
  ].join('\n');

  const LLM_DEFAULTS = { apiKey: '', temperature: '', concurrency: 4, batchSize: 10, batchChars: 2000 };

  const DEFAULTS = {
    targetLang: 'zh-CN',
    engine: 'microsoft',
    displayMode: 'bilingual', // 'bilingual' | 'translation'
    style: 'none',
    color: '#3f56e0',
    floatBall: true,
    ballTop: 62, // percent of viewport height
    hoverKey: 'Control', // 'Control' | 'Alt' | 'Shift' | 'off'
    selectionTranslate: true,
    inputTranslate: true,
    inputTargetLang: 'en',
    autoTranslate: false, // translate every page whose language differs from targetLang
    alwaysSites: [],
    neverSites: [],
    manualSites: [],
    cacheSelection: false,
    cacheMaxMB: 50,
    cacheDays: 30,
    systemPrompt: '',
    customCss: '',
    engines: {
      microsoft: { concurrency: 6, batchSize: 40, batchChars: 4500 },
      google: { concurrency: 6, batchSize: 1, batchChars: 4500 },
      openai: { ...LLM_DEFAULTS, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
      claude: { ...LLM_DEFAULTS, baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5' },
      gemini: { ...LLM_DEFAULTS, baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
    },
  };

  const SAMPLE = {
    'zh-CN': '并排阅读两种语言，会让你以一种好的方式慢下来。',
    'zh-TW': '並排閱讀兩種語言，會讓你以一種好的方式慢下來。',
    ja: '二つの言語を並べて読むと、いい意味でゆっくりになる。',
    ko: '두 언어를 나란히 읽으면 좋은 의미로 속도가 느려진다.',
    fr: 'Lire deux langues côte à côte vous ralentit, dans le bon sens.',
    de: 'Zwei Sprachen nebeneinander zu lesen, bremst einen auf gute Weise.',
    es: 'Leer dos idiomas uno al lado del otro te frena de buena manera.',
    ru: 'Чтение двух языков бок о бок замедляет вас — в хорошем смысле.',
    en: 'Reading two languages side by side slows you down in a good way.',
    pt: 'Ler em dois idiomas lado a lado faz você desacelerar, no bom sentido.',
    it: 'Leggere in due lingue affiancate ti rallenta, in senso positivo.',
    ar: 'تجعلك قراءة لغتين جنبًا إلى جنب تتمهل، وهذا أمر جيد.',
    vi: 'Đọc song song hai ngôn ngữ giúp bạn chậm lại theo hướng tích cực.',
    th: 'การอ่านสองภาษาควบคู่กันทำให้คุณช้าลงในทางที่ดี',
    id: 'Membaca dua bahasa berdampingan membuatmu melambat dalam arti yang baik.',
    tr: 'İki dili yan yana okumak sizi iyi anlamda yavaşlatır.',
    uk: 'Читання двома мовами паралельно уповільнює вас у доброму сенсі.',
    pl: 'Czytanie w dwóch językach obok siebie spowalnia cię w dobrym sensie.',
    nl: 'Twee talen naast elkaar lezen vertraagt je op een goede manier.',
  };

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const clone = (v) => Array.isArray(v) ? v.map(clone) : isObj(v) ? merge({}, v) : v;
  function merge(base, over) {
    const out = {};
    for (const source of [base, over]) {
      if (!isObj(source)) continue;
      for (const [key, value] of Object.entries(source)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
        out[key] = isObj(value) && own(out, key) && isObj(out[key]) ? merge(out[key], value) : clone(value);
      }
    }
    return out;
  }

  const createDefaults = () => clone(DEFAULTS);
  const MAX_SETTINGS_BYTES = 1024 * 1024;
  const ranges = { ballTop: [0, 100], concurrency: [1, 50], batchSize: [1, 100], batchChars: [200, 20000],
    cacheMaxMB: [1, 1024], cacheDays: [1, 365] };
  const languages = LANGUAGES.map(([code]) => code);
  const enums = { targetLang: languages, inputTargetLang: languages, engine: Object.keys(ENGINES),
    style: STYLES.map(([style]) => style), displayMode: ['bilingual', 'translation'], hoverKey: ['Control', 'Alt', 'Shift', 'off'] };

  function check(valid, field) {
    if (!valid) throw new Error('设置无效：' + field);
  }

  function hostname(value) {
    if (typeof value !== 'string') return '';
    const name = value.trim().toLowerCase().replace(/\.$/, '');
    if (!name || name.length > 253 || /[\s\\/?#@%]/.test(name) || (name.includes(':') && !name.endsWith(']'))) return '';
    try {
      const host = new URL('https://' + name).hostname;
      if (host.startsWith('[')) return host;
      return host.split('.').every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ? host : '';
    } catch { return ''; }
  }

  function endpoint(value) {
    check(typeof value === 'string' && value.length <= 2048, '接口地址');
    const text = value.trim();
    check(/^https?:\/\/[^/]/i.test(text) && !/[\s\\?#@]/.test(text), '接口地址');
    let url;
    try { url = new URL(text); } catch { throw new Error('接口地址无效'); }
    check(hostname(url.hostname) && (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)), '请使用 HTTPS 或本机 HTTP 地址');
    return url.href.replace(/\/+$/, '');
  }

  function field(key, value, fallback) {
    if (own(enums, key)) check(enums[key].includes(value), key);
    else if (own(ranges, key)) {
      const [min, max] = ranges[key];
      check(Number.isInteger(value) && value >= min && value <= max, key);
    } else if (key === 'temperature') {
      if (value === '') return '';
      check((typeof value === 'number' || (typeof value === 'string' && /^(?:\d+\.?\d*|\.\d+)$/.test(value))) &&
        Number(value) >= 0 && Number(value) <= 2, key);
      return String(Number(value));
    } else if (Array.isArray(fallback)) {
      check(Array.isArray(value) && value.length <= 2000, key);
      const hosts = value.map(hostname);
      check(hosts.every(Boolean), key);
      return [...new Set(hosts)];
    } else if (key === 'color') check(typeof value === 'string' && /^#[\da-f]{6}$/i.test(value), key);
    else if (typeof fallback === 'boolean') check(typeof value === 'boolean', key);
    else {
      const max = { model: 512, apiKey: 8192, systemPrompt: 32768, customCss: 131072 }[key];
      check(typeof value === 'string' && value.length <= max, key);
      if (key === 'apiKey' || key === 'model') {
        check(!/[\x00-\x1f\x7f]/.test(value), key);
        return value.trim();
      }
    }
    return value;
  }

  // Only inactive endpoints live in profiles. The active pair stays in the 0.2.0 fields.
  function switchEndpoint(id, cfg, address) {
    const url = endpoint(address);
    if (cfg.baseUrl === url) return;
    const profiles = cfg.profiles ??= {};
    if (cfg.baseUrl) profiles[cfg.baseUrl] = { apiKey: cfg.apiKey, model: cfg.model };
    const preset = id === 'openai' && OPENAI_PRESETS.find((p) => p.baseUrl === url);
    const model = url === DEFAULTS.engines[id].baseUrl ? DEFAULTS.engines[id].model : preset?.model || '';
    Object.assign(cfg, { baseUrl: url, apiKey: '', model }, profiles[url]);
    delete profiles[url];
    check(Object.keys(profiles).length <= 100, '接口数量');
  }

  function readProfiles(value, active) {
    check(isObj(value) && Object.keys(value).length <= 100, '接口列表');
    const profiles = {};
    for (const [address, pair] of Object.entries(value)) {
      const url = endpoint(address);
      check(url !== active && !own(profiles, url) && isObj(pair) && Object.keys(pair).length === 2, '接口配置');
      profiles[url] = { apiKey: field('apiKey', pair.apiKey), model: field('model', pair.model) };
    }
    return profiles;
  }

  function applySettings(base, raw, mode) {
    const out = clone(base);
    const patch = mode === 'patch';
    const strict = mode !== 'load';
    function each(obj, fn) {
      if (!isObj(obj)) { if (strict) check(false, '对象'); return; }
      for (const [key, value] of Object.entries(obj)) {
        try { fn(key, value); } catch (err) { if (strict) throw err; }
      }
    }
    each(raw, (key, value) => {
      if (patch && key === 'siteChanges') {
        const list = value?.list;
        check(['alwaysSites', 'neverSites', 'manualSites'].includes(list), key);
        const remove = new Set(field(list, value.remove, []));
        const add = field(list, value.add, []);
        out[list] = field(list, [...new Set([...out[list].filter((host) => !remove.has(host)), ...add])], []);
        return;
      }
      if (patch && key === 'siteRule') {
        const host = hostname(value?.host);
        check(host && ['manual', 'always', 'never', 'default'].includes(value.rule), key);
        for (const rule of ['manual', 'always', 'never']) {
          const list = rule + 'Sites';
          out[list] = out[list].filter((entry) => entry !== host);
          if (rule === value.rule) out[list].push(host);
          check(out[list].length <= 2000, list);
        }
        return;
      }
      check(own(DEFAULTS, key), key);
      if (key !== 'engines') { out[key] = field(key, value, DEFAULTS[key]); return; }
      each(value, (id, data) => {
        check(own(ENGINES, id) && isObj(data), '翻译服务');
        const cfg = out.engines[id];
        const defaults = DEFAULTS.engines[id];
        if (ENGINES[id].llm) {
          if (patch) {
            if (own(data, 'expectedBaseUrl')) check(endpoint(data.expectedBaseUrl) === cfg.baseUrl, '接口已变更，请刷新设置');
            if (own(data, 'baseUrl')) switchEndpoint(id, cfg, data.baseUrl);
          } else if (own(data, 'baseUrl')) {
            cfg.baseUrl = '';
            cfg.baseUrl = endpoint(data.baseUrl);
            if (cfg.baseUrl !== defaults.baseUrl) cfg.model = id === 'openai' ? OPENAI_PRESETS.find((p) => p.baseUrl === cfg.baseUrl)?.model || '' : '';
          } else check(!data.apiKey, '密钥缺少接口地址');
        }
        each(data, (name, v) => {
          if (ENGINES[id].llm) {
            if (name === 'baseUrl' || (patch && name === 'expectedBaseUrl')) return;
            if (!patch && name === 'profiles') { cfg.profiles = readProfiles(v, cfg.baseUrl); return; }
          }
          check(own(defaults, name), id + '.' + name);
          cfg[name] = field(name, v, defaults[name]);
        });
        if (strict && ENGINES[id].llm) {
          const keys = [cfg, ...Object.values(cfg.profiles || {})].map((pair) => pair.apiKey).filter(Boolean);
          check(keys.length === new Set(keys).size, '不同接口不能复用 API Key');
        }
      });
    });
    return out;
  }

  const normalizeSettings = (raw) => applySettings(DEFAULTS, raw, 'load');
  const applyPatch = (settings, patch) => applySettings(settings, patch, 'patch');
  function validateSettings(raw) {
    check(isObj(raw) && isObj(raw.engines), '缺少翻译服务');
    const added = ['manualSites', 'cacheSelection', 'cacheDays', 'cacheMaxMB'];
    for (const key of Object.keys(DEFAULTS)) check(added.includes(key) || own(raw, key), '缺少 ' + key);
    for (const [id, cfg] of Object.entries(DEFAULTS.engines)) {
      check(isObj(raw.engines[id]) && Object.keys(cfg).every((k) => own(raw.engines[id], k)), '缺少 ' + id + ' 配置');
    }
    const json = JSON.stringify(raw);
    check(json.length <= MAX_SETTINGS_BYTES && encodeURIComponent(json).replace(/%../g, '_').length <= MAX_SETTINGS_BYTES, '文件过大');
    return applySettings(DEFAULTS, raw, 'import');
  }

  async function loadSettings() {
    const { settings } = await DuetAPI.storage.local.get('settings');
    return normalizeSettings(settings);
  }

  async function requestSettings(message) {
    const reply = await DuetAPI.runtime.sendMessage(message);
    if (!reply?.ok || !reply.data) throw new Error(reply?.error || '设置保存失败');
    return normalizeSettings(reply.data);
  }
  const saveSettings = (patch) => requestSettings({ type: 'saveSettings', patch });
  const replaceSettings = (settings) => requestSettings({ type: 'replaceSettings', settings: validateSettings(settings) });
  const resetSettings = () => requestSettings({ type: 'resetSettings' });

  // The background listener wraps this promise in its normal {ok, data/error} response.
  let writes = Promise.resolve();
  function handleSettingsMessage(msg, sender) {
    const write = writes.then(async () => {
      if (sender?.id && chrome.runtime.id) check(sender.id === chrome.runtime.id, '消息来源');
      let next;
      switch (msg.type) {
        case 'saveSettings': next = applyPatch(await loadSettings(), msg.patch); break;
        case 'replaceSettings': next = validateSettings(msg.settings); break;
        case 'resetSettings': next = createDefaults(); break;
        default: throw new Error('未知设置操作');
      }
      await DuetAPI.storage.local.set({ settings: next });
      return next;
    });
    writes = write.catch(() => {});
    return write;
  }

  const langName = (code) => (LANGUAGES.find((l) => l[0] === code) || [code, code, code])[2];
  const matches = (host, entry) => entry && (host === entry || host.endsWith('.' + entry));
  function hostMatches(host, list) {
    const name = hostname(host);
    return list.some((entry) => matches(name, hostname(entry)));
  }

  function siteRule(host, settings) {
    const name = hostname(host);
    let best = 'default';
    let length = 0;
    for (const rule of ['never', 'manual', 'always']) {
      for (const value of settings[rule + 'Sites'] || []) {
        const entry = hostname(value);
        if (entry.length > length && matches(name, entry)) { best = rule; length = entry.length; }
      }
    }
    return best;
  }

  function engineProblem(settings, id = settings.engine) {
    if (!own(ENGINES, id)) return '未知翻译服务';
    if (!ENGINES[id].llm) return '';
    const cfg = settings.engines?.[id];
    let url;
    try { url = new URL(endpoint(cfg?.baseUrl)); } catch { return '接口地址无效'; }
    if (!cfg.model?.trim()) return '未填写模型';
    const official = OPENAI_PRESETS.some((p) => p.baseUrl.startsWith('https:') && new URL(p.baseUrl).hostname === url.hostname.replace(/\.$/, ''));
    if ((id !== 'openai' || official) && !cfg.apiKey?.trim()) return '未填写 API Key';
    return '';
  }

  return {
    LANGUAGES, ENGINES, OPENAI_PRESETS, STYLES, DEFAULTS, DEFAULT_SYSTEM_PROMPT, SAMPLE, MAX_SETTINGS_BYTES,
    merge, createDefaults, normalizeSettings, validateSettings, applyPatch, loadSettings, saveSettings,
    replaceSettings, resetSettings, handleSettingsMessage, langName, hostMatches, siteRule, engineProblem,
  };
})();
