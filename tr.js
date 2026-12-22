/* Korean → English helpers shared by the admin page (and the one-time bulk script).
   Uses Google Translate's free web endpoint; text is only sent when an admin presses "영어 자동 번역". */
(function (root) {
  const HANGUL = /[가-힣]/;
  const hasKo = s => HANGUL.test(String(s || ''));
  const decode = s => String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // a text block's HTML ↔ plain lines (same shape the admin editor uses)
  const htmlLines = h => decode(String(h || '').replace(/<\/div>\s*<div>/g, '\n').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')).replace(/[​]/g, '').split('\n');
  const linesHtml = ls => ls.map(l => '<div>' + esc(l) + '</div>').join('');

  async function gt(text) {
    const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=ko&tl=en&dt=t&q=' + encodeURIComponent(text));
    if (!r.ok) throw new Error('번역 서버 응답 ' + r.status);
    const j = await r.json();
    return (j[0] || []).map(x => x[0] || '').join('');
  }
  // translate many short strings; only the Korean ones are sent, in batches of lines
  async function lines(arr) {
    const out = arr.slice(), idx = [];
    arr.forEach((s, i) => { if (hasKo(s)) idx.push(i); });
    for (let a = 0; a < idx.length;) {
      let b = a, len = 0;
      while (b < idx.length && (b === a || len + arr[idx[b]].length < 1200)) { len += arr[idx[b]].length + 1; b++; }
      const part = idx.slice(a, b), src = part.map(i => arr[i].replace(/\s+/g, ' ').trim());
      let res = (await gt(src.join('\n'))).split('\n');
      if (res.length !== src.length) res = await Promise.all(src.map(s => gt(s)));
      part.forEach((i, k) => { out[i] = (res[k] || '').trim(); });
      a = b;
    }
    return out;
  }
  // fill p.en = {t,desc,cl,vol,ch,award,etc,ln, and for exhibitions pl,full,host,org,what} and English for text blocks (m[3]); '-' hides a Korean block whose English twin follows it
  async function post(p) {
    const f = ['t', 'desc', 'cl', 'vol', 'ch', 'award', 'etc', 'pl', 'full', 'host', 'org', 'what'], links = (p.links || []).map(l => l[0] || '');
    // a field with several lines (the description) is translated line by line, so its paragraphs stay
    const src = f.map(k => String(p[k] || '').split('\n')), flat = src.flat();
    const tr = await lines([...flat, ...links]);
    const en = {};
    let at = 0;
    f.forEach((k, i) => { const v = tr.slice(at, at += src[i].length).join('\n'); if (hasKo(p[k])) en[k] = v; });
    if (links.some(hasKo)) en.ln = tr.slice(flat.length);
    p.en = en;
    const mods = p.m || [];
    for (let i = 0; i < mods.length; i++) {
      const m = mods[i]; if (m[0] !== 't') continue;
      if (!hasKo(m[1])) { m.length = 3; continue; }
      const nx = mods[i + 1], nxText = nx && nx[0] === 't' ? htmlLines(nx[1]).join(' ') : '';
      const myText = htmlLines(m[1]).join(' ');
      if (nx && nx[0] === 't' && !hasKo(nx[1]) && (nxText.match(/[a-z]/gi) || []).length >= 30 && myText.length >= 20) { m[3] = '-'; continue; }
      m[3] = linesHtml(await lines(htmlLines(m[1])));
    }
    // quotes and text cells inside 2-column rows
    for (const m of mods) {
      const cells = m[0] === 'q' || m[0] === 'h' ? [m] : m[0] === 'r' ? (m[1] || []).filter(x => x && x[0] === 't') : [];
      for (const x of cells) { if (hasKo(x[1])) x[3] = linesHtml(await lines(htmlLines(x[1]))); else x.length = Math.min(x.length, 3); }
    }
    return p;
  }
  root.mkTr = { hasKo, htmlLines, linesHtml, lines, post };
})(typeof window !== 'undefined' ? window : globalThis);
