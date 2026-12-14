/* Studio Toolkit Mac app: stands in for the Claude artifact runtime.
   window.claude.use("db") and use("user") are answered by a local file store in the
   Rust side of the app (src-tauri/src/store.rs), so the toolkit page runs unchanged.
   Every window (main + timer pop-out) gets the same data: each write goes to Rust,
   which saves it to disk and broadcasts the new document to all windows. */
(() => {
  const T = window.__TAURI__;
  if (!T) return; // opened outside the app (e.g. a plain browser): leave the page alone
  const invoke = T.core.invoke;
  const listen = T.event.listen;
  const label = T.window.getCurrentWindow().label;

  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  let cache = null;      // { collection: { id: data } }
  const seen = {};       // "col/id" -> last applied sequence number
  const subs = {};       // collection -> [{ next, error }]

  const snap = col => {
    const m = (cache && cache[col]) || {};
    const ids = Object.keys(m);
    return {
      docs: ids.map(id => ({ id, data: () => clone(m[id]) })),
      size: ids.length,
      empty: !ids.length,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  };
  const fire = col => {
    for (const s of subs[col] || []) {
      try { s.next(snap(col)); } catch (e) { console.error(e); }
    }
  };
  let queued = new Set(), timer = null;
  const fireSoon = col => {
    queued.add(col);
    if (timer) return;
    timer = Promise.resolve().then(() => {
      const cols = [...queued]; queued = new Set(); timer = null;
      cols.forEach(fire);
    });
  };
  // Apply a change that Rust confirmed. Older sequence numbers are ignored, so a
  // late event can never roll a document back.
  const apply = ch => {
    if (!cache || !ch) return;
    const k = ch.col + "/" + ch.id;
    if ((seen[k] || 0) >= ch.seq) return;
    seen[k] = ch.seq;
    const m = cache[ch.col] || (cache[ch.col] = {});
    if (ch.doc === null || ch.doc === undefined) delete m[ch.id];
    else m[ch.id] = ch.doc;
    fireSoon(ch.col);
  };

  const ready = invoke("db_load").then(d => { cache = d; return d; });
  listen("db-change", e => apply(e.payload));
  listen("db-reset", () => location.reload());

  const write = async (col, id, op, data) => {
    await ready;
    const ch = await invoke("db_write", { col, id, op, data: data === undefined ? null : clone(data) });
    apply(ch);
  };

  const db = {
    collection(col) {
      return {
        onSnapshot(next, error) {
          const s = { next, error: error || (() => {}) };
          (subs[col] = subs[col] || []).push(s);
          ready.then(() => { try { next(snap(col)); } catch (e) { console.error(e); } },
                     err => s.error(err));
          return () => { subs[col] = (subs[col] || []).filter(x => x !== s); };
        },
        doc(id) {
          return {
            id,
            set: data => write(col, id, "set", data),
            update: data => write(col, id, "update", data),
            delete: () => write(col, id, "delete"),
            get: async () => {
              await ready;
              const d = cache[col] && cache[col][id];
              return { id, exists: d !== undefined, data: () => clone(d) };
            },
          };
        },
      };
    },
  };
  const user = { canEdit: async () => true, id: "local" };

  window.claude = window.claude || {};
  window.claude.use = async what => (what === "db" ? db : what === "user" ? user : null);

  /* App helpers the toolkit page calls (see the "Mac app" block patched into index.html). */
  const win = T.window.getCurrentWindow();
  window.APP = {
    popwin: label === "popup",
    keywin: label === "keys",
    invoke,
    listen,
    togglePopWin() {
      if (this.popwin) return win.close();
      return invoke("popup_open");
    },
    toggleKeysWin() {
      if (this.keywin) return win.close();
      return invoke("keys_open");
    },
    closeWin() { return win.close(); },
    dragWin() { return win.startDragging(); },
    toMain(fn, args) { return invoke("main_cmd", { cmd: { fn, args } }); },
    writeContent(name, text) { return invoke("content_write", { name, text }); },
  };

  // Web links open in the default browser instead of inside the app window.
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href");
    if (/^(https?:|mailto:)/i.test(href)) {
      e.preventDefault();
      invoke("open_url", { url: a.href });
    }
  }, true);

  if (window.APP.popwin) document.documentElement.classList.add("popwin");
  if (window.APP.keywin) document.documentElement.classList.add("keywin");
})();
