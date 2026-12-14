// End-to-end test of the Mac app's front end in Chromium, with the Rust side stood in by Node.
// It checks the page runs on the local store, both windows share data, edits reach the JSON
// files, and the pop-out window behaves. Run: node tests/app_test.js [shots dir]
// Needs Playwright (PLAYWRIGHT env var = path to the playwright module) and web/ built.
const path = require("path"), fs = require("fs"), http = require("http");
const { chromium } = require(process.env.PLAYWRIGHT || "playwright");
const WEB = path.join(__dirname, "..", "web");
const SHOTS = process.argv[2] || null;

const results = [];
const ok = (name, cond, extra) => { results.push([!!cond, name]); console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); };

// ---- stand-in for src-tauri (same rules as store.rs) ----
const COLS = ["plugins", "gear", "updates", "projects", "ideas", "edits"];
const store = {}; for (const c of COLS) store[c] = JSON.parse(fs.readFileSync(path.join(WEB, "seed", c + ".json"), "utf8"));
// The release starts with no projects; the tests add one pinned project of their own.
store.projects["test-mxm6lep1"] = { artist: "test", bpm: 130, checks: {}, created: "2026-12-13T18:32:39.589Z", genre: "rock", inst: ["drums", "bass", "guitars", "vocals", "agt", "keys", "synth", "orch"], na: {}, name: "test", notes: {}, pinned: true, scope: ["recording", "editing", "mixing", "mastering"] };
let seq = 0; const content = {}; const calls = [];
const merge = (a, b) => { for (const k in b) { const v = b[k]; if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) merge(a[k], v); else a[k] = v; } };
const pages = {};
async function emit(name, payload, only) {
  for (const [label, pg] of Object.entries(pages)) if (!only || only === label) await pg.evaluate(([n, p]) => window.__emit(n, p), [name, payload]).catch(() => {});
}
async function invoke(label, cmd, a) {
  calls.push([label, cmd, a]);
  switch (cmd) {
    case "db_load": return JSON.parse(JSON.stringify(store));
    case "db_write": {
      const { col, id, op, data } = a; const docs = store[col];
      if (!docs) throw "Unknown collection";
      if (op === "set") docs[id] = JSON.parse(JSON.stringify(data));
      else if (op === "update") { if (!docs[id]) throw "No document to update"; merge(docs[id], JSON.parse(JSON.stringify(data))); }
      else if (op === "delete") delete docs[id];
      const ch = { col, id, doc: docs[id] === undefined ? null : JSON.parse(JSON.stringify(docs[id])), seq: ++seq };
      setTimeout(() => emit("db-change", ch), 5);
      return ch;
    }
    case "content_write": JSON.parse(a.text); content[a.name] = a.text; return null;
    case "main_cmd": setTimeout(() => emit("main-cmd", a.cmd, "main"), 5); return null;
    default: return null; // popup_open, open_url, __close, __drag: recorded in calls
  }
}

const MOCK = label => `
  window.__evl={};window.__emit=(n,p)=>(window.__evl[n]||[]).forEach(cb=>cb({payload:p}));
  window.__TAURI__={core:{invoke:(c,a)=>window.__inv(c,a||{})},
    event:{listen:(n,cb)=>{(window.__evl[n]=window.__evl[n]||[]).push(cb);return Promise.resolve(()=>{})}},
    window:{getCurrentWindow:()=>({label:${JSON.stringify(label)},close:()=>window.__inv("__close",{}),startDragging:()=>window.__inv("__drag",{})})}};`;

(async () => {
  const srv = http.createServer((q, r) => {
    let f = path.join(WEB, decodeURIComponent(q.url.split("?")[0].split("#")[0])); if (f.endsWith("/")) f += "index.html";
    fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); r.end(); return; }
      const ty = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2" }[path.extname(f)] || "application/json";
      r.writeHead(200, { "content-type": ty }); r.end(b); });
  }).listen(0);
  const port = srv.address().port, url = `http://127.0.0.1:${port}/index.html`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
  const external = [];
  async function openWin(label, vp) {
    const pg = await browser.newPage({ viewport: vp });
    const errs = []; pg.on("pageerror", e => errs.push(String(e))); // Chromium asks the test server for /favicon.ico (the app never does); real 404s are caught by the response listener.
    pg.on("console", m => { if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) errs.push(m.text()); });
    pg.on("response", rs => { if (rs.status() >= 400) errs.push("HTTP " + rs.status() + " " + rs.url()); });
    pg.on("request", rq => { if (!rq.url().startsWith(`http://127.0.0.1:${port}`) && !rq.url().startsWith("data:")) external.push(rq.url()); });
    await pg.exposeFunction("__inv", (c, a) => invoke(label, c, a));
    await pg.addInitScript(MOCK(label));
    pages[label] = pg; pg.errs = errs;
    await pg.goto(url + (label === "main" ? "#plugins" : ""));
    return pg;
  }

  // ---- main window ----
  const main = await openWin("main", { width: 1300, height: 900 });
  await main.waitForFunction(() => document.querySelectorAll("#main details, #main .item").length > 50, null, { timeout: 15000 }).catch(() => {});
  const nPl = await main.evaluate(() => document.querySelectorAll("#main details.item").length);
  ok("plugins render from the local store (201 seeded)", nPl >= 150, `${nPl} rows`);
  ok("no 'can't reach database' message", !(await main.evaluate(() => document.body.innerText.includes("can't reach the library database"))));
  await main.waitForTimeout(800);
  const fonts = await main.evaluate(async () => { await document.fonts.ready; return ["600 14px 'IBM Plex Mono'", "400 14px Inter"].map(f => document.fonts.check(f)); });
  ok("bundled fonts load (Plex Mono, Inter)", fonts.every(Boolean));
  if (SHOTS) await main.screenshot({ path: path.join(SHOTS, "main-plugins.png") });

  // timer in the tab bar follows the pinned seeded project
  const tname = await main.evaluate(() => (document.querySelector("#tmr .tn") || {}).textContent);
  ok("tab-bar timer shows the pinned project", tname === "test", tname);
  await main.click("#tmr [data-tplay]");
  await main.waitForTimeout(300);
  ok("start timer writes timer.start to projects", !!(store.projects["test-mxm6lep1"].timer || {}).start);
  await main.click("#tmr [data-tplay]");
  await main.waitForTimeout(300);
  const t = store.projects["test-mxm6lep1"].timer;
  ok("pause timer clears start (null tombstone kept, acc set)", t && t.start === null && typeof t.acc === "number", JSON.stringify(t));

  // open the docked popup, then pop it out with ⧉
  await main.click("#tmr [data-ttoggle]");
  await main.waitForSelector("#tpanel:not([hidden]) [data-tfloat]");
  const fl = await main.$eval("#tpanel [data-tfloat]", b => b.title);
  ok("⧉ button offers the pop-out window", /Pop out/.test(fl), fl);
  await main.click("#tpanel [data-tfloat]");
  await main.waitForTimeout(200);
  ok("⧉ asks the app to open the pop-out window", calls.some(c => c[0] === "main" && c[1] === "popup_open"));
  ok("docked popup closes when it pops out", await main.$eval("#tpanel", p => p.hidden));

  // ---- pop-out window ----
  const pop = await openWin("popup", { width: 430, height: 560 });
  await pop.waitForSelector("#tpanel:not([hidden]) .tbar", { timeout: 10000 });
  const geo = await pop.evaluate(() => { const r = document.getElementById("tpanel").getBoundingClientRect(); return [r.left, r.top, Math.round(r.width), Math.round(r.height), innerWidth, innerHeight,
    getComputedStyle(document.querySelector("nav.tabs")).display, getComputedStyle(document.getElementById("main")).display]; });
  ok("pop-out: popup fills the window", Math.abs(geo[0]) < 1 && Math.abs(geo[1]) < 1 && Math.abs(geo[2] - geo[4]) <= 2 && Math.abs(geo[3] - geo[5]) <= 2, JSON.stringify(geo));
  ok("pop-out: page chrome hidden", geo[6] === "none" && geo[7] === "none");
  ok("pop-out: shows the project", (await pop.textContent("#tpanel .thead b")) === "test");
  ok("pop-out: has a play button in the group row", !!(await pop.$("#tpanel .tgplay")));
  if (SHOTS) await pop.screenshot({ path: path.join(SHOTS, "popout.png") });

  // tick a check in the pop-out -> main window updates
  const first = await pop.$eval("#tpanel [data-pjchk]", b => b.dataset.pjchk);
  const iid = first.split("|")[1];
  await pop.click(`#tpanel [data-pjchk="${first}"]`);
  await pop.waitForTimeout(400);
  ok("pop-out tick saved", !!(store.projects["test-mxm6lep1"].checks || {})[iid]);
  await main.click("#tmr [data-ttoggle]"); await main.waitForTimeout(200);
  const mainTicked = await main.evaluate(id => { const b = document.querySelector(`#tpanel [data-pjchk$="|${id}"]`); return b ? (b.checked ? "done" : "unticked") : "gone (moved on)"; }, iid);
  ok("main window sees the pop-out's tick", !/^$/.test(mainTicked) && (mainTicked.includes("done") || mainTicked.includes("gone")), mainTicked);
  await main.keyboard.press("Escape");

  // timer from the pop-out's group-row play button shows running in main
  await pop.click("#tpanel .tgplay"); await main.waitForTimeout(400);
  ok("main tab-bar timer runs after starting it in the pop-out", await main.$eval("#tmr .tplay", b => b.classList.contains("run")));
  await pop.click("#tpanel .tgplay"); await pop.waitForTimeout(300);

  // Escape and outside clicks do not close the pop-out's popup
  await pop.keyboard.press("Escape"); await pop.waitForTimeout(100);
  ok("pop-out: Escape keeps the popup open", !(await pop.$eval("#tpanel", p => p.hidden)));

  // "Project" button -> main window opens the project
  await pop.click("#tpanel [data-tgo]"); await main.waitForTimeout(400);
  ok("pop-out Project button asks the main window", calls.some(c => c[0] === "popup" && c[1] === "main_cmd" && c[2].cmd.fn === "tgo"));
  ok("main window switched to Projects", (await main.evaluate(() => location.hash)) === "#projects");

  // × closes the pop-out window, ⧉ in the pop-out too
  await pop.click("#tpanel [data-tclose]");
  ok("pop-out × closes its window", calls.some(c => c[0] === "popup" && c[1] === "__close"));
  ok("pop-out has no ↙ button (the × closes it)", (await pop.$$("#tpanel [data-tfloat]")).length === 0);
  ok("pop-out × sits at the right end of the title row", await pop.evaluate(() => { const x = document.querySelector("#tpanel .thead [data-tclose]").getBoundingClientRect(), h = document.querySelector("#tpanel .thead").getBoundingClientRect(); return h.right - x.right < 14; }));
  // dragging the title bar moves the native window
  const hb = await pop.$eval("#tpanel .thead b", e => { const r = e.getBoundingClientRect(); return [r.left + 5, r.top + r.height / 2]; });
  await pop.mouse.move(hb[0], hb[1]); await pop.mouse.down(); await pop.mouse.up();
  ok("pop-out title bar drags the window", calls.some(c => c[0] === "popup" && c[1] === "__drag"));

  // ---- keys pop-out window ----
  await main.goto(url + "#keys"); await main.waitForSelector("[data-kpop]");
  await main.click("[data-kpop]");
  ok("keys pop-out button asks the app for the keys window", calls.some(c => c[0] === "main" && c[1] === "keys_open"));
  ok("main window shows no in-page floating keyboard", await main.$eval("#kfloat", k => k.hidden));
  const keys = await openWin("keys", { width: 860, height: 520 });
  await keys.waitForSelector("#kfloat:not([hidden]) .key");
  const kg = await keys.evaluate(() => { const r = document.getElementById("kfloat").getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight]; });
  ok("keys window: keyboard fills the window", Math.abs(kg[0]) < 1 && Math.abs(kg[1]) < 1 && Math.abs(kg[2] - kg[4]) <= 2 && Math.abs(kg[3] - kg[5]) <= 2, JSON.stringify(kg));
  ok("keys window: only the keyboard shows", await keys.evaluate(() => ["header.top", "nav.tabs", "#main", "#kfgrip", "#tpanel"].every(q => { const e = document.querySelector(q); return !e || getComputedStyle(e).display === "none"; })));
  ok("keys window: no ↙ dock button", (await keys.$$("#kfloat svg path[d^='M2.5 6.5']")).length === 0);
  const kx = await keys.evaluate(() => { const x = document.querySelector("#kfloat .kfclose"), r = x.getBoundingClientRect(), t = document.querySelector("#kfloat .kftabs").getBoundingClientRect(), cs = getComputedStyle(x);
    const tabs = [...document.querySelectorAll("#kfloat [data-kftab]")].map(b => b.getBoundingClientRect());
    return { txt: x.textContent, top: r.top - t.top, right: innerWidth - r.right, w: r.width, h: r.height, overlap: tabs.some(b => b.right > r.left - 4 && b.top < r.bottom && b.bottom > r.top), color: cs.color, border: cs.borderColor, font: cs.fontSize }; });
  ok("keys window: × in the top right corner, clear of the tabs", kx.txt === "×" && kx.top < 14 && kx.right < 16 && !kx.overlap, JSON.stringify(kx));
  const px = await pop.evaluate(() => { const x = document.querySelector("#tpanel .thead [data-tclose]"), r = x.getBoundingClientRect(), cs = getComputedStyle(x); return { w: r.width, h: r.height, color: cs.color, border: cs.borderColor }; });
  ok("keys window: × looks like the timer pop-out's ×", Math.abs(kx.w - px.w) < 1.5 && Math.abs(kx.h - px.h) < 1.5 && kx.color === px.color && kx.border === px.border, JSON.stringify(px));
  if (SHOTS) await keys.screenshot({ path: path.join(SHOTS, "keys-popout.png") });
  await keys.click("#kfloat [data-kftab]:nth-child(3)");
  ok("keys window: tabs still switch groups", await keys.evaluate(() => document.querySelectorAll("#kfloat .key.dim").length > 0));
  const tb = await keys.$eval("#kfloat .kftabs", e => { const r = e.getBoundingClientRect(); return [r.right - 80, r.bottom - 3]; });
  await keys.mouse.move(tb[0], tb[1]); await keys.mouse.down(); await keys.mouse.up();
  ok("keys window: tab row drags the window", calls.some(c => c[0] === "keys" && c[1] === "__drag"));
  await keys.setViewportSize({ width: 600, height: 380 }); await keys.waitForTimeout(200);
  const kg2 = await keys.evaluate(() => { const r = document.getElementById("kfloat").getBoundingClientRect(); return [r.width, r.height, innerWidth, innerHeight]; });
  ok("keys window: keyboard follows a window resize", Math.abs(kg2[0] - kg2[2]) <= 2 && Math.abs(kg2[1] - kg2[3]) <= 2, JSON.stringify(kg2));
  if (SHOTS) await keys.screenshot({ path: path.join(SHOTS, "keys-popout-small.png") });
  await keys.click("#kfloat .kfclose");
  ok("keys window: × closes the window", calls.some(c => c[0] === "keys" && c[1] === "__close"));
  ok("no script errors (keys)", keys.errs.length === 0, keys.errs.slice(0, 3).join(" | "));

  // ---- edits fold into the JSON files ----
  await main.waitForTimeout(900);
  ok("JSON files written on launch", ["protools.json", "guide.json", "workflow.json", "projects.json"].every(n => content[n]), Object.keys(content).join(","));
  const same = JSON.stringify(JSON.parse(fs.readFileSync(path.join(WEB, "protools.json"), "utf8"))) === content["protools.json"];
  ok("with no edits, protools.json matches the original", same);
  const pj = JSON.parse(fs.readFileSync(path.join(WEB, "projects.json"), "utf8"));
  const g = pj.workflows[0].groups[0]; const hideId = g.items[1].id;
  await main.evaluate(async ([gid, hid]) => {
    const db = await window.claude.use("db");
    const key = "cg~" + gid + "~";
    await db.collection("edits").doc(key.replace(/[^A-Za-z0-9_-]/g, c => "." + c.charCodeAt(0).toString(36))).set({ key, k: "cg", s: gid, i: "", at: new Date().toISOString(), lbl: "test",
      v: { add: [{ id: "u-test1", t: "A brand new check", after: "", at: new Date().toISOString() }], hide: { [hid]: new Date().toISOString() }, text: {} } });
  }, [g.id, hideId]);
  await main.waitForTimeout(1200);
  const pj2 = JSON.parse(content["projects.json"] || "{}");
  const g2 = pj2.workflows && pj2.workflows[0].groups.find(x => x.id === g.id);
  ok("added check is in projects.json", g2 && g2.items[0].id === "u-test1" && !("added" in g2.items[0]));
  const hid = g2 && g2.items.find(x => x.id === hideId);
  ok("removed check stays in projects.json as retired, in place", hid && hid.retired === true && g2.items.indexOf(hid) === 2);
  const pt = JSON.parse(fs.readFileSync(path.join(WEB, "protools.json"), "utf8")); const sec = pt.sections[0], it = sec.items[0];
  await main.evaluate(async ([s, i]) => {
    const db = await window.claude.use("db"); const key = "pt~" + s + "~" + i;
    await db.collection("edits").doc(key.replace(/[^A-Za-z0-9_-]/g, c => "." + c.charCodeAt(0).toString(36))).set({ key, k: "pt", s, i, v: { t: "Edited title" }, at: new Date().toISOString(), lbl: "x" });
  }, [sec.id, it.id]);
  await main.waitForTimeout(1200);
  ok("Pro Tools edit is in protools.json", JSON.parse(content["protools.json"]).sections[0].items[0].t === "Edited title");

  // ---- external links open in the browser ----
  await main.goto(url + "#plugins"); await main.waitForTimeout(1200);
  await main.evaluate(() => { const d = document.querySelector("#main details.item"); d.open = true; });
  await main.waitForTimeout(200);
  const href = await main.evaluate(() => { const a = document.querySelector('#main details.item[open] a[href^="http"]'); if (!a) return null; a.click(); return a.href; });
  ok("web links go to the default browser", href && calls.some(c => c[1] === "open_url" && c[2].url === href), href);
  ok("app stays on the toolkit after a link click", (await main.evaluate(() => location.href)).startsWith(url));

  ok("nothing loaded from the internet (offline)", external.length === 0, external.slice(0, 3).join(" "));
  ok("no script errors (main)", main.errs.length === 0, main.errs.join(" | "));
  ok("no script errors (pop-out)", pop.errs.length === 0, pop.errs.slice(0, 3).join(" | "));

  const failed = results.filter(r => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close(); srv.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
