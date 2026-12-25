/* Language checks shared by page, hover, selection and automatic translation. */
var DuetLanguage = (() => {
  const count = (text, re) => (text.match(re) || []).length;
  // Distinctive characters give stronger evidence than the page's lang attribute.
  // Unknown Han text still needs a decision from the detector or the translator.
  const simplified = /[汉语书学习发国体这来门见说简话译读写龙车电网页软开关测试设爱万与为时从乐风东带数据进实过现产长间还个对广应处价线机种认问题气动层级属标记选览优传递复载资历录务图链显区备无点击让会变样经运听头卖猫创医药楼压权规轻转连续归库齐条该将确类强际论达视别场总组队块档声节计给丽旧错湾脑讯欢请专扩浏贝适键盘离随费换远删栏帮笔较买结战园缘许]/gu;
  const traditional = /[漢語書學習發國體這來門見說簡話譯讀寫龍車電網頁軟開關測試設愛萬與為時從樂風東帶數據進實過現產長間還個對廣應處價線機種認問題氣動層級屬標記選覽優傳遞復載資歷錄務圖鏈顯區備無點擊讓會變樣經運聽頭賣貓創醫藥樓壓權規輕轉連續歸庫齊條該將確類強際論達視別場總組隊塊檔聲節計給麗舊錯灣腦訊歡請專擴瀏貝適鍵盤離隨費換遠刪欄幫筆較買結戰園緣許臺後隻雲]/gu;

  function scriptMatch(text, target) {
    const sample = text.slice(0, 4096);
    const letters = count(sample, /\p{L}/gu);
    if (!letters) return 'yes';
    const share = re => count(sample, re) / letters;
    const lang = target.split('-')[0];
    if (lang === 'zh') {
      if (share(/\p{Script=Han}/gu) < 0.5 || share(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) >= 0.05) return 'no';
      const s = count(sample, simplified), t = count(sample, traditional);
      if (s === t) return 'maybe';
      return (target === 'zh-TW' ? t > s : s > t) ? 'yes' : 'no';
    }
    if (lang === 'ja') return share(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) >= 0.1 ? 'yes' : 'no';
    if (lang === 'ko') return share(/\p{Script=Hangul}/gu) >= 0.5 ? 'yes' : 'no';
    if (lang === 'th') return share(/\p{Script=Thai}/gu) >= 0.5 ? 'yes' : 'no';
    if (lang === 'ar') return share(/\p{Script=Arabic}/gu) >= 0.5 ? 'maybe' : 'no';
    if (lang === 'ru' || lang === 'uk') return share(/\p{Script=Cyrillic}/gu) >= 0.5 ? 'maybe' : 'no';
    return share(/\p{Script=Latin}/gu) >= 0.5 ? 'maybe' : 'no';
  }

  function detect(text) {
    return new Promise(resolve => {
      try {
        chrome.i18n.detectLanguage(text.slice(0, 4096), result => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(result);
        });
      } catch { resolve(null); }
    });
  }

  async function isInLanguage(text, target) {
    const match = scriptMatch(text, target);
    if (match !== 'maybe') return match === 'yes';
    const result = await detect(text);
    const top = result?.languages?.[0];
    const reliable = top && (result.isReliable || top.percentage >= 80);
    if (target.startsWith('zh-')) {
      const hint = reliable && top.language !== 'zh' ? top.language : globalThis.document?.documentElement?.lang;
      if (/^zh-(?:TW|HK|MO|Hant)\b/i.test(hint)) return target === 'zh-TW';
      if (/^zh-(?:CN|SG|Hans)\b/i.test(hint)) return target === 'zh-CN';
      // With no variant evidence, common Han phrases are usually identical.
      return !reliable || top.language === 'zh';
    }
    if (reliable && top.language !== 'und') return top.language.split('-')[0] === target;
    return target === 'ar';
  }

  function worthTranslating(text, prose, target) {
    if (text.length < 2 || !/\p{L}/u.test(prose)) return false;
    if (/^(?:https?:\/\/|www\.)\S+$/i.test(text) || /^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(text)) return false;
    return scriptMatch(text, target) !== 'yes';
  }

  return { scriptMatch, isInLanguage, worthTranslating };
})();
