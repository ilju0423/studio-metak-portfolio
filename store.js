// Shared storage for the portfolio. Everything editable lives in a private GitHub repo, reached only
// through the portfolio API (a Cloudflare Worker that holds the GitHub token and checks the PIN).
// The browser never holds the GitHub token. Needs config.js (MK_API) loaded first.
(function () {
  const BASE = String(window.MK_API || "").replace(/\/$/, "");
  const API = BASE + "/c/";
  // sessions: viewing lasts on this device (30 days), admin only for this browser tab (12 hours)
  const KEY = { view: "mk_sess", admin: "mk_asess" };
  const store = r => r === "admin" ? sessionStorage : localStorage;
  const readSess = r => { try { const s = JSON.parse(store(r).getItem(KEY[r]) || "null"); return s && s.exp > Date.now() ? s : null; } catch (e) { return null; } };
  // a client session (people outside the company) always wins on the portfolio page, so an admin session left in
  // the same tab never widens what the client page shows. The admin page and its preview use the admin session.
  const adminSide = /admin/.test(location.pathname) || /[?&]preview=/.test(location.search);
  const roleNow = () => { const v = readSess("view"); return !adminSide && v && v.role === "client" ? "view" : readSess("admin") ? "admin" : "view"; };
  const tokenFor = () => (readSess(roleNow()) || {}).token || "";
  const hdr = (accept) => ({ Accept: accept || "application/vnd.github+json", Authorization: "Bearer " + tokenFor() });
  const enc = s => { const b = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(bin); };
  const url = p => API + p.split('/').map(encodeURIComponent).join('/');
  // Copies of private data kept on this device: the last project list and loaded images.
  // They go as soon as no session is left (logout, expiry, PIN change), so a shared computer keeps nothing.
  const IMGC = 'mk-img', PCK = 'mk_pcache';
  const forget = () => { try { localStorage.removeItem(PCK); localStorage.removeItem('mk_hearts_cache'); } catch (e) {} try { if (window.caches) caches.delete(IMGC).catch(() => {}); } catch (e) {} };
  const forgetIfOut = () => { if (!readSess('view') && !readSess('admin')) forget(); };
  forgetIfOut();
  const expired = r => { if (r.status === 401) { try { if (roleNow() === 'admin') sessionStorage.removeItem(KEY.admin); else localStorage.removeItem(KEY.view); } catch (e) {} forgetIfOut(); window.dispatchEvent(new Event('mk-logout')); } };
  const imgCache = () => window.caches ? caches.open(IMGC).catch(() => null) : Promise.resolve(null);
  async function getText(p) {
    const r = await fetch(url(p) + '?ref=main&t=' + Date.now(), { cache: 'no-store', headers: hdr('application/vnd.github.raw') });
    if (r.status === 404) return null;
    if (!r.ok) { expired(r); throw new Error('읽기 실패 ' + r.status); }
    return r.text();
  }
  async function getSha(p) {
    const r = await fetch(url(p) + '?ref=main&t=' + Date.now(), { cache: 'no-store', headers: hdr('application/vnd.github.object') });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('읽기 실패 ' + r.status);
    return (await r.json()).sha;
  }
  async function put(p, b64, msg, sha, extra) {
    const r = await fetch(url(p), { method: 'PUT', headers: hdr(), body: JSON.stringify({ message: msg, content: b64, branch: 'main', ...(sha ? { sha } : {}), ...(extra || {}) }) });
    if (!r.ok) { expired(r); const e = new Error('저장 실패 ' + r.status); e.status = r.status; try { const j = await r.json(); e.code = j.error; e.left = j.left; } catch (x) {} throw e; }
    return r.json();
  }
  const blobs = new Map();
  function loadPriv(im) {
    const p = im.getAttribute('data-priv'); if (!p) return; im.removeAttribute('data-priv');
    // retry a few times (slow phone networks, brief GitHub hiccups); the placeholder stays blank, never a broken-image icon
    const load = n => window.MK.imageURL(p).then(u => { im.src = u; }).catch(() => { if (n < 4) setTimeout(() => load(n + 1), 1500 * (n + 1)); });
    load(0);
  }
  const lazy = 'IntersectionObserver' in window ? new IntersectionObserver(es => {
    for (const e of es) if (e.isIntersecting) { lazy.unobserve(e.target); loadPriv(e.target); }
  }, { rootMargin: '800px 0px' }) : null;
  window.MK = {
    ready: !!window.MK_API,
    // ask the API for a session with a 4-digit PIN; returns {ok} or {ok:false, error:"wrong"|"locked", left}
    async login(pin, role) {
      role = role === "admin" ? "admin" : "view";
      try {
        const r = await fetch(BASE + "/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin, role, dev: vid }) }); // dev: wrong tries are counted per device
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return { ok: false, error: j.error || "server", left: j.left };
        // nothing from an earlier full login on this device may stay behind for a client
        if (j.role === 'client') forget();
        store(role).setItem(KEY[role], JSON.stringify({ token: j.token, exp: j.exp, role: j.role }));
        return { ok: true };
      } catch (e) { return { ok: false, error: "network" }; }
    },
    isClient: () => !adminSide && (readSess("view") || {}).role === "client",
    loggedIn: r => !!readSess(r === "admin" ? "admin" : "view"),
    logout(r) { try { store(r).removeItem(KEY[r]); } catch (e) {} forgetIfOut(); },
    forget,
    deviceId: () => vid,
    // drop kept images that no post uses any more (text = the current projects.json)
    async prune(text) {
      const c = await imgCache(); if (!c) return;
      for (const k of await c.keys()) { const p = decodeURIComponent(new URL(k.url).pathname.split('/c/')[1] || ''); if (p && !text.includes(p)) c.delete(k); }
    },
    authHeader: () => "Bearer " + tokenFor(),
    contentURL: url,
    async getJSON(p, fallback) { const t = await getText(p); if (t == null) return fallback; try { return JSON.parse(t); } catch (e) { return fallback; } },
    // update(json) receives the latest stored value and returns the new value; retried on conflicts
    // extra: more fields for the API (e.g. {currentPin} when changing a PIN)
    async updateJSON(p, update, msg, extra) {
      for (let i = 0; i < 4; i++) {
        const t = await getText(p); const sha = t == null ? null : await getSha(p);
        const next = update(t == null ? undefined : JSON.parse(t));
        try { await put(p, enc(JSON.stringify(next, null, 1) + '\n'), msg, sha, extra); return next; }
        catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
      }
      throw new Error('다른 사람이 동시에 저장 중입니다. 잠시 후 다시 시도해 주세요');
    },
    putBase64: (p, b64, msg) => put(p, b64, msg),
    isPrivate: s => typeof s === 'string' && s.startsWith('priv/'),
    // object URL for an uploaded (private) image
    async imageURL(p) {
      if (blobs.has(p)) return blobs.get(p);
      const pr = (async () => {
        const c = await imgCache(), key = url(p);
        const hit = c && await c.match(key).catch(() => null);
        if (hit) return URL.createObjectURL(await hit.blob());
        const r = await fetch(key + '?ref=main', { cache: 'no-store', headers: hdr('application/vnd.github.raw') });
        if (!r.ok) { expired(r); throw new Error(r.status); }
        const b = await r.blob();
        if (c && (readSess('view') || readSess('admin'))) c.put(key, new Response(b, { headers: { 'Content-Type': b.type || 'application/octet-stream' } })).catch(() => {});
        return URL.createObjectURL(b);
      })();
      blobs.set(p, pr); pr.catch(() => blobs.delete(p)); // a failed load is not remembered, so it can be tried again
      return pr;
    },
    // swap <img data-priv="priv/..."> placeholders under root for loaded images.
    // lazy list-card covers (.pc) are fetched only when they come near the screen.
    hydrate(root) {
      (root || document).querySelectorAll('img[data-priv]').forEach(im => {
        if (lazy && im.loading === 'lazy' && im.closest('.pc,.ex')) { if (!im.__mkq) { im.__mkq = 1; lazy.observe(im); } return; }
        loadPriv(im);
      });
    },
    // YouTube thumbnails: try the smaller WebP first, then the JPG, then the always-present hq one.
    // A missing size comes back as a 120px grey placeholder (sometimes without an error), hence the onload check.
    ytFallback(im) {
      const id = im.getAttribute('data-yt'), s = im.src;
      if (/vi_webp/.test(s)) im.src = 'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg';
      else if (/maxresdefault/.test(s)) im.src = 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg';
      else im.onerror = im.onload = null;
    }
  };
  // ---- visit statistics (kept in our own API database; see the admin page "방문 통계") ----
  // vid: a random id this browser makes for itself, so repeat visits can be told apart. No names, no IP.
  const vid = (() => { try { let v = localStorage.getItem('mk_vid'); if (!v) { v = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('mk_vid', v); } return v; } catch (e) { return 'anon'; } })();
  const send = (body) => fetch(BASE + '/ev', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenFor() }, body: JSON.stringify({ vid, ...body }) })
    .then(r => r.ok ? r.json() : {}).catch(() => ({}));
  // time counts only while the page is on screen
  const clock = () => ({ ms: 0, on: document.hidden ? 0 : Date.now() });
  const secsOf = c => Math.round((c.ms + (c.on ? Date.now() - c.on : 0)) / 1000);
  let visit = null, view = null, visitP = null;
  const flush = () => { for (const t of [visit, view]) if (t && t.id) send({ kind: 'secs', id: t.id, secs: secsOf(t.c) }); };
  document.addEventListener('visibilitychange', () => {
    for (const t of [visit, view]) if (t) { if (document.hidden) { if (t.c.on) { t.c.ms += Date.now() - t.c.on; t.c.on = 0; } } else t.c.on = Date.now(); }
    if (document.hidden) flush();
  });
  window.addEventListener('pagehide', flush);
  window.MK.track = {
    async visit() {
      if (visit || !tokenFor()) return;
      let ref = ''; try { const r = new URL(document.referrer); if (r.host !== location.host) ref = r.host; } catch (e) {}
      const t = visit = { c: clock() };
      visitP = send({ kind: 'visit', ref }).then(j => { t.id = j.id; });
      await visitP;
    },
    async view(pid) {
      window.MK.track.end();
      if (!tokenFor()) return;
      const t = view = { c: clock(), pid };
      if (visitP) await visitP; // a post opened straight from a link: link it to the visit
      const vis = visit && visit.id;
      t.id = (await send({ kind: 'view', pid, vis })).id;
    },
    end() { if (view && view.id) send({ kind: 'secs', id: view.id, secs: secsOf(view.c) }); view = null; },
  };

  // render helper: src attribute for public paths, placeholder + data-priv for private uploads
  const YT = /^https:\/\/i\.ytimg\.com\/vi\/([\w-]{6,20})\/maxresdefault\.jpg$/;
  window.MK.src = s => {
    if (window.MK.isPrivate(s)) return 'src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-priv="' + String(s).replace(/"/g, '&quot;') + '"';
    const y = String(s).match(YT);
    if (y) return 'src="https://i.ytimg.com/vi_webp/' + y[1] + '/maxresdefault.webp" data-yt="' + y[1] + '" onerror="MK.ytFallback(this)" onload="this.naturalWidth<=120&&MK.ytFallback(this)"';
    return 'src="' + String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"';
  };
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) window.MK.hydrate(n.tagName === 'IMG' ? n.parentNode : n); })
    .observe(document.documentElement, { childList: true, subtree: true });
})();
