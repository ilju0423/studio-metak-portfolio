// Shared storage for the portfolio: everything editable lives in the private repo (projects, PIN settings, uploads, hearts).
// Needs sha.js and config.js (HEART_ENC, HEART_REPO) loaded first.
(function () {
  const REPO = window.HEART_REPO || 'ilju0423/metak-hearts';
  const API = 'https://api.github.com/repos/' + REPO + '/contents/';
  const LOCK_KEY = '0606'; // key the access token was locked with (fixed; not the viewing PIN)
  let tok = '';
  try {
    const [salt, hex] = String(window.HEART_ENC || '').split(':');
    const b = hex.match(/../g).map(x => parseInt(x, 16));
    let k = [];
    for (let i = 0; k.length < b.length; i++) k = k.concat(window.mkSha256('mkheart:' + LOCK_KEY + ':' + salt + ':' + i).match(/../g).map(x => parseInt(x, 16)));
    const t = new TextDecoder().decode(Uint8Array.from(b, (x, i) => x ^ k[i]));
    if (/^(github_pat_|ghp_)\w+$/.test(t)) tok = t;
  } catch (e) {}
  const hdr = (accept) => ({ Accept: accept || 'application/vnd.github+json', Authorization: 'Bearer ' + tok, 'X-GitHub-Api-Version': '2022-11-28' });
  const enc = s => { const b = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(bin); };
  const url = p => API + p.split('/').map(encodeURIComponent).join('/');
  async function getText(p) {
    const r = await fetch(url(p) + '?ref=main&t=' + Date.now(), { cache: 'no-store', headers: hdr('application/vnd.github.raw') });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('읽기 실패 ' + r.status);
    return r.text();
  }
  async function getSha(p) {
    const r = await fetch(url(p) + '?ref=main&t=' + Date.now(), { cache: 'no-store', headers: hdr('application/vnd.github.object') });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('읽기 실패 ' + r.status);
    return (await r.json()).sha;
  }
  async function put(p, b64, msg, sha) {
    const r = await fetch(url(p), { method: 'PUT', headers: hdr(), body: JSON.stringify({ message: msg, content: b64, branch: 'main', ...(sha ? { sha } : {}) }) });
    if (!r.ok) { const e = new Error('저장 실패 ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  const blobs = new Map();
  window.MK = {
    ready: !!tok,
    token: () => tok,
    async getJSON(p, fallback) { const t = await getText(p); if (t == null) return fallback; try { return JSON.parse(t); } catch (e) { return fallback; } },
    // update(json) receives the latest stored value and returns the new value; retried on conflicts
    async updateJSON(p, update, msg) {
      for (let i = 0; i < 4; i++) {
        const t = await getText(p); const sha = t == null ? null : await getSha(p);
        const next = update(t == null ? undefined : JSON.parse(t));
        try { await put(p, enc(JSON.stringify(next, null, 1) + '\n'), msg, sha); return next; }
        catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
      }
      throw new Error('다른 사람이 동시에 저장 중입니다. 잠시 후 다시 시도해 주세요');
    },
    putBase64: (p, b64, msg) => put(p, b64, msg),
    isPrivate: s => typeof s === 'string' && s.startsWith('priv/'),
    // object URL for an uploaded (private) image
    async imageURL(p) {
      if (blobs.has(p)) return blobs.get(p);
      const pr = fetch(url(p) + '?ref=main', { headers: hdr('application/vnd.github.raw') }).then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); }).then(b => URL.createObjectURL(b));
      blobs.set(p, pr); pr.catch(() => blobs.delete(p)); // a failed load is not remembered, so it can be tried again
      return pr;
    },
    // swap <img data-priv="priv/..."> placeholders under root for loaded images
    hydrate(root) {
      (root || document).querySelectorAll('img[data-priv]').forEach(im => {
        const p = im.getAttribute('data-priv'); im.removeAttribute('data-priv');
        // retry a few times (slow phone networks, brief GitHub hiccups); the placeholder stays blank, never a broken-image icon
        const load = n => window.MK.imageURL(p).then(u => { im.src = u; }).catch(() => { if (n < 4) setTimeout(() => load(n + 1), 1500 * (n + 1)); });
        load(0);
      });
    }
  };
  // render helper: src attribute for public paths, placeholder + data-priv for private uploads
  window.MK.src = s => window.MK.isPrivate(s)
    ? 'src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-priv="' + String(s).replace(/"/g, '&quot;') + '"'
    : 'src="' + String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"';
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) window.MK.hydrate(n.tagName === 'IMG' ? n.parentNode : n); })
    .observe(document.documentElement, { childList: true, subtree: true });
})();
