((bg) => {
  const marker = /\[\s*\[|\]\s*\]|［［|］］/;

  function batches(items, { id, cfg, llm }) {
    const size = id === 'google' ? 1 : Math.max(1, Number(cfg.batchSize) || 1);
    const limit = Math.max(1, Number(cfg.batchChars) || 4500);
    const groups = [];
    let group = [], chars = 0;
    for (const item of items) {
      const single = llm && marker.test(item.text);
      if (single || group.length >= size || chars + item.text.length > limit) {
        group = [];
        chars = 0;
      }
      if (single) {
        groups.push([item]);
        continue;
      }
      if (!group.length) groups.push(group);
      group.push(item);
      chars += item.text.length;
    }
    return groups;
  }

  function userPrompt(texts, to) {
    if (texts.length === 1) return texts[0];
    return [
      `Translate every paragraph below into ${DUET.langName(to)}.`,
      'Keep each marker exactly once, in order, at the beginning of its own line.',
      'Write only the translated paragraph after each marker.', '',
      ...texts.map((text, i) => `[[${i + 1}]] ${text}`),
    ].join('\n');
  }

  // A missing boundary may have merged two translations. Discard the entire batch.
  function parseBatch(output, count) {
    const parts = output.trim().split(/(?:^|\n)[ \t]*\[\[(\d+)\]\]/);
    if (parts[0] || parts.length !== 2 * count + 1) return null;
    const results = [];
    for (let i = 1; i <= count; i++) {
      const text = parts[2 * i].trim();
      if (parts[2 * i - 1] !== String(i) || !text || marker.test(text)) return null;
      results.push(text);
    }
    return results;
  }
  Object.assign(bg, { batches, userPrompt, parseBatch });
})(DUET_BG);
