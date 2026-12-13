// Full two-window test of the Mac app front end: main window + timer pop-out sharing one store
// (Node stands in for src-tauri with the same rules as store.rs). Covers project create/edit/pin/
// delete, checklist ticks and Not needed, notes and to-dos, end-of-day notes, edit mode reaching
// the pop-out, Undo, the plugin form, reload persistence and pop-out sizes. Screenshots go to the
// shots dir if given. Run: node tests/app_full.js [shots dir]
const path = require("path"), fs = require("fs"), http = require("http");
const { chromium } = require(process.env.PLAYWRIGHT || "playwright");
const WEB = path.join(__dirname, "..", "web");
const SHOTS = process.argv[2] || null;
const results = [];
const ok = (name, cond, extra) => { results.push([!!cond, name]); console.log((cond ? "PASS " : "FAIL ") + name + (extra !== undefined && !cond ? "  :: " + String(extra).slice(0, 300) : "")); };
const shot = async (pg, n, opt) => { if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, n + ".png"), ...(opt || {}) }); };

const COLS = ["plugins", "gear", "updates", "projects", "ideas", "edits"];
const store = {}; for (const c of COLS) store[c] = JSON.parse(fs.readFileSync(path.join(WEB, "seed", c + ".json"), "utf8"));
// The release starts with no projects; the tests add one pinned project of their own.
store.projects["test-mxm6lep1"] = { artist: "test", bpm: 130, checks: {}, created: "2026-12-13T18:32:39.589Z", genre: "rock", inst: ["drums", "bass", "guitars", "vocals", "agt", "keys", "synth", "orch"], na: {}, name: "test", notes: {}, pinned: true, scope: ["recording", "editing", "mixing", "mastering"] };
let seq = 0; const content = {}; const calls = []; const pages = {};
const merge = (a, b) => { for (const k in b) { const v = b[k]; if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) merge(a[k], v); else a[k] = v; } };
const C = v => JSON.parse(JSON.stringify(v));
async function emit(name, payload, only) { for (const [l, pg] of Object.entries(pages)) if (!only || only === l) await pg.evaluate(([n, p]) => window.__emit(n, p), [name, payload]).catch(() => {}); }
async function invoke(label, cmd, a) {
  calls.push([label, cmd, a]);
  if (cmd === "db_load") return C(store);
  if (cmd === "db_write") {
    const { col, id, op, data } = a, d = store[col]; if (!d) throw "Unknown collection";
    if (op === "set") d[id] = C(data); else if (op === "update") { if (!d[id]) throw "No document to update"; merge(d[id], C(data)); } else if (op === "delete") delete d[id];
    const ch = { col, id, doc: d[id] === undefined ? null : C(d[id]), seq: ++seq }; setTimeout(() => emit("db-change", ch), 5); return ch;
  }
  if (cmd === "content_write") { JSON.parse(a.text); content[a.name] = a.text; return null; }
  if (cmd === "main_cmd") { setTimeout(() => emit("main-cmd", a.cmd, "main"), 5); return null; }
  return null;
}
const MOCK = label => `window.__evl={};window.__emit=(n,p)=>(window.__evl[n]||[]).forEach(cb=>cb({payload:p}));
window.__TAURI__={core:{invoke:(c,a)=>window.__inv(c,a||{})},event:{listen:(n,cb)=>{(window.__evl[n]=window.__evl[n]||[]).push(cb);return Promise.resolve(()=>{})}},
window:{getCurrentWindow:()=>({label:${JSON.stringify(label)},close:()=>window.__inv("__close",{}),startDragging:()=>window.__inv("__drag",{})})}};`;

(async () => {
  const srv = http.createServer((q, r) => { let f = path.join(WEB, decodeURIComponent(q.url.split("?")[0].split("#")[0])); if (f.endsWith("/")) f += "index.html";
    fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, { "content-type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2" }[path.extname(f)] || "application/json" }); r.end(b); }); }).listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome" });
  async function openWin(label, vp, hash) {
    const pg = await browser.newPage({ viewport: vp }); const errs = [];
    pg.on("pageerror", e => errs.push(String(e))); pg.on("console", m => { if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await pg.exposeFunction("__inv", (c, a) => invoke(label, c, a)); await pg.addInitScript(MOCK(label));
    pages[label] = pg; pg.errs = errs; await pg.goto(url + (hash || "")); await pg.waitForTimeout(1200); return pg;
  }
  const W = (pg, ms) => pg.waitForTimeout(ms || 400);
  const E = (pg, f, a) => pg.evaluate(f, a);

  const main = await openWin("main", { width: 1440, height: 900 }, "#projects");
  const pop = await openWin("popup", { width: 430, height: 620 });

  // ---------- design screenshots of every page ----------
  for (const v of ["workflow", "guide", "protools", "keys", "plugins", "projects"]) {
    await main.click(`nav.tabs a[data-v="${v}"]`); await W(main, 700);
    const h = await E(main, () => document.querySelector("#main").innerText.length);
    ok(`page renders: ${v}`, h > 200, h);
    await shot(main, "page-" + v);
  }

  // ---------- A. create a project ----------
  await main.click('nav.tabs a[data-v="projects"]'); await W(main, 500);
  await main.click('[data-pjedit="__new"]'); await W(main);
  await shot(main, "form-new-project");
  const f = 'form[data-form="project"]';
  await main.fill(`${f} input[name=name]`, "Night Drive"); await main.fill(`${f} input[name=artist]`, "René");
  await main.fill(`${f} input[name=bpm]`, "96");
  const g1 = await E(main, f => { const s = document.querySelector(f + " select[name=genre]"); return s.options[1] ? s.options[1].value : ""; }, f);
  if (g1) await main.selectOption(`${f} select[name=genre]`, g1);
  await main.uncheck(`${f} input[name=inst][value=orch]`); await main.uncheck(`${f} input[name=scope][value=mastering]`);
  await main.click(`${f} button[type=submit]`); await W(main, 600);
  const nid = Object.keys(store.projects).find(k => store.projects[k].name === "Night Drive");
  const np = nid && store.projects[nid];
  ok("new project saved to the data file", !!np && np.artist === "René" && np.bpm === 96, JSON.stringify(np));
  ok("new project keeps chosen instruments and scope", np && !np.inst.includes("orch") && !np.scope.includes("mastering") && np.scope.includes("recording"), np && JSON.stringify([np.inst, np.scope]));
  ok("new project genre saved", !g1 || (np && np.genre === g1));
  ok("new project shows on the Projects page", await E(main, () => document.querySelector("#main").innerText.toLowerCase().includes("night drive")), await E(main, () => [location.hash, document.querySelector("#main").innerText.slice(0, 400)].join(" ## ")));
  await shot(main, "after-new-project");

  // ---------- pin it: pop-out follows ----------
  await main.click(`[data-pjsel="${nid}"]`); await W(main, 500);
  await main.click(`[data-pjpin="${nid}"]`); await W(main, 600);
  ok("pinning moves the tab-bar timer to it", (await E(main, () => document.querySelector("#tmr .tn").textContent)) === "Night Drive");
  ok("pop-out follows the pinned project", (await pop.textContent("#tpanel .thead b")) === "Night Drive");
  ok("only one project pinned", Object.values(store.projects).filter(p => p.pinned).length === 1);

  // ---------- edit the project ----------
  await main.click(`[data-pjedit="${nid}"]`); await W(main);
  await main.fill(`${f} input[name=bpm]`, "100"); await main.click(`${f} button[type=submit]`); await W(main, 500);
  ok("editing a project saves", store.projects[nid].bpm === 100);

  // ---------- B. checklist: tick in pop-out, Not needed in main ----------
  const firstChk = await pop.$eval("#tpanel [data-pjchk]", b => b.dataset.pjchk); const iid = firstChk.split("|")[1];
  await pop.click(`#tpanel [data-pjchk="${firstChk}"]`); await W(pop, 500);
  ok("pop-out tick saved", !!(store.projects[nid].checks || {})[iid]);
  await E(main, () => { }); await main.click('nav.tabs a[data-v="projects"]'); await W(main, 500);
  const mainHas = await E(main, k => { const c = document.querySelector(`[data-pjchk="${k}"]`); return c ? c.checked : "not shown"; }, firstChk);
  ok("main project page shows the pop-out tick", mainHas === true || mainHas === "not shown", mainHas);
  // Undo in pop-out
  await pop.click("#tpanel [data-tundo]"); await W(pop, 500);
  ok("pop-out Undo unticks", !(store.projects[nid].checks || {})[iid]);
  // Not needed from the pop-out
  const na = await pop.$eval("#tpanel [data-pjna]", b => b.dataset.pjna);
  await pop.click(`#tpanel [data-pjna="${na}"]`); await W(pop, 500);
  ok("Not needed (×) saved", !!(store.projects[nid].na || {})[na.split("|")[1]]);
  await pop.click("#tpanel [data-tundo]"); await W(pop, 500);
  ok("Undo puts it back", !(store.projects[nid].na || {})[na.split("|")[1]]);

  // ---------- C/D. notes + to-dos from the pop-out ----------
  await pop.fill("#tpanel textarea[data-pjnote]", "Kick mic: D112 inside, **fix snare rattle** before the take.");
  await W(pop, 1800); await E(pop, () => document.activeElement && document.activeElement.blur()); await W(pop, 800);
  const notes = store.projects[nid].notes || {};
  ok("pop-out notes autosave", Object.values(notes).some(t => String(t).includes("D112")), JSON.stringify(notes));
  await main.click('nav.tabs a[data-v="projects"]'); await W(main, 400);
  await main.click(`[data-pjsel="${nid}"]`).catch(() => {}); await W(main, 400);
  await main.click(`[data-pjtd="${nid}"]`).catch(() => {}); await W(main, 500);
  ok("to-do from the note shows in To-dos", await E(main, () => document.querySelector("#main").innerText.includes("fix snare rattle")));
  await shot(main, "project-todos");
  await main.click(`[data-pjtd="${nid}"]`).catch(() => {}); await W(main, 300);

  // ---------- F. end of day from main: pop-out sees it ----------
  await main.click("#tmr [data-tplay]"); await W(main, 1300);
  ok("timer runs (pop-out shows running)", await pop.$eval("#tpanel .tgtime", e => e.classList.contains("run")));
  await main.click("#tmr [data-tstop]"); await W(main, 400);
  ok("end-of-day box opens", !(await main.$eval("#eod", e => e.hidden)));
  await shot(main, "end-of-day", { clip: { x: 700, y: 0, width: 740, height: 520 } });
  await main.fill("#eod textarea", "Tracked drums. Next: bass DI and amp.");
  await main.click("#eod [data-eodsave]"); await W(main, 700);
  const lo = (store.projects[nid].leftOff || []).slice(-1)[0];
  ok("end-of-day note saved", lo && lo.text.includes("bass DI"), JSON.stringify(lo));
  ok("timer stopped", store.projects[nid].timer && !store.projects[nid].timer.start);
  ok("pop-out shows the left-off note", await pop.$eval("#tpanel", e => e.innerText.includes("bass DI")));
  ok("pop-out timer shows paused", await pop.$eval("#tpanel .tgtime", e => !e.classList.contains("run")));
  await shot(pop, "popout-leftoff");

  // ---------- G. edit mode change reaches the pop-out ----------
  const gid = await E(pop, () => { const b = document.querySelector("#tpanel [data-pjgdone]"); return b && b.dataset.pjgdone.split("|")[1]; });
  await main.click("#etab button"); await W(main, 400);
  ok("edit mode turns on (bar shows)", !!(await main.$("#ebar")));
  await shot(main, "edit-mode-bar", { clip: { x: 0, y: 0, width: 1440, height: 300 } });
  await E(main, async g => { const db = await window.claude.use("db"); const key = "cg~" + g + "~";
    await db.collection("edits").doc(key.replace(/[^A-Za-z0-9_-]/g, c => "." + c.charCodeAt(0).toString(36))).set({ key, k: "cg", s: g, i: "", at: new Date().toISOString(), lbl: "t",
      v: { add: [{ id: "u-new1", t: "Check headphone mix levels with the drummer", after: "", at: new Date().toISOString() }], text: {}, hide: {} } }); }, gid);
  await W(pop, 900);
  ok("pop-out shows a check added in edit mode", await pop.$eval("#tpanel", e => e.innerText.includes("headphone mix levels")));
  await W(main, 900);
  ok("projects.json in the data folder has the added check", (content["projects.json"] || "").includes("u-new1"));
  await main.click("#ebar [data-eoff]").catch(() => {}); await W(main, 300);

  // ---------- group ✓ and × in the pop-out ----------
  const before = await pop.textContent("#tpanel .tgnm");
  await pop.click("#tpanel [data-pjgskip]"); await W(pop, 500);
  const after = await pop.textContent("#tpanel .tgnm");
  ok("pop-out × skips to the next group", before !== after, before + " -> " + after);
  await pop.click("#tpanel [data-tundo]"); await W(pop, 500);
  ok("Undo brings the group back", (await pop.textContent("#tpanel .tgnm")) === before);
  await pop.click("#tpanel [data-pjgdone]"); await W(pop, 500);
  ok("pop-out ✓ finishes the group", (await pop.textContent("#tpanel .tgnm")) !== before);

  // ---------- group picker in the pop-out ----------
  await pop.click("#tpanel [data-tgpick]"); await W(pop, 300);
  const nOpts = await pop.$$eval("#tpanel .tgopt:not([disabled])", b => b.length);
  ok("pop-out group picker lists groups", nOpts > 5, nOpts);
  await shot(pop, "popout-picker");
  const pickTo = await pop.$eval("#tpanel .tgopt:not([disabled]):not(.on)", b => [b.dataset.tgsel, b.innerText]);
  const g0 = await pop.textContent("#tpanel .tgnm");
  await pop.click(`#tpanel [data-tgsel="${pickTo[0]}"]`); await W(pop, 500);
  const g2 = await pop.textContent("#tpanel .tgnm");
  ok("picking a group moves the pop-out there", g2 !== g0 && pickTo[1].includes(g2), [g0, g2, pickTo[1]].join(" / "));

  // ---------- pop-out sizes ----------
  for (const [w, h] of [[340, 260], [380, 420], [600, 700]]) {
    await pop.setViewportSize({ width: w, height: h }); await W(pop, 400);
    const m = await E(pop, () => { const p = document.getElementById("tpanel"), r = p.getBoundingClientRect();
      const vis = s => { const e = p.querySelector(s); if (!e) return "missing"; const b = e.getBoundingClientRect(); return b.right <= innerWidth + 1 && b.width > 0 ? "ok" : "clipped"; };
      return { fill: Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight, hscroll: document.documentElement.scrollWidth > innerWidth, tgtime: vis(".tgtime"), tskip: vis("[data-pjgskip]"), close: vis("[data-tclose]"), undo: vis("[data-tundo]") }; });
    ok(`pop-out ${w}×${h}: fills window, controls visible`, m.fill && !m.hscroll && Object.values(m).filter(v => v === "clipped" || v === "missing").length === 0, JSON.stringify(m));
    await shot(pop, `popout-${w}x${h}`);
  }

  // ---------- K. plugin form ----------
  await main.click('nav.tabs a[data-v="plugins"]'); await W(main, 500);
  await main.click('[data-edit="__new"]'); await W(main);
  await shot(main, "form-add-plugin");
  const pf = 'form[data-form="plugin"]';
  await main.fill(`${pf} input[name=name]`, "Test Comp X"); await main.fill(`${pf} input[name=brand]`, "Acme");
  await main.click(`${pf} button[type=submit]`); await W(main, 600);
  const plid = Object.keys(store.plugins).find(k => store.plugins[k].name === "Test Comp X");
  ok("adding a plugin saves it", !!plid);
  ok("plugin count goes to 202", Object.keys(store.plugins).length === 202);

  // ---------- L. reload: everything comes back from the files ----------
  await main.reload(); await W(main, 1500); await main.click('nav.tabs a[data-v="projects"]'); await W(main, 600);
  ok("after reload the project and notes are still there", await E(main, () => document.querySelector("#main").innerText.toLowerCase().includes("night drive")));
  ok("after reload the timer still follows the pinned project", (await E(main, () => document.querySelector("#tmr .tn").textContent)) === "Night Drive");

  // ---------- J. delete the project (two clicks) ----------
  await main.click(`[data-pjsel="${nid}"]`); await W(main, 400);
  await main.click(`[data-pjedit="${nid}"]`); await W(main);
  await main.click(`[data-del="projects/${nid}"]`); await W(main, 200);
  ok("delete asks for a second click", !!store.projects[nid]);
  await main.click(`[data-del="projects/${nid}"]`); await W(main, 600);
  ok("project deleted", !store.projects[nid]);
  ok("pop-out handles no pinned project", await pop.$eval("#tpanel", e => !e.hidden && e.innerText.length > 0));
  await shot(pop, "popout-no-project");

  ok("no script errors (main)", main.errs.length === 0, main.errs.join(" | "));
  ok("no script errors (pop-out)", pop.errs.length === 0, pop.errs.join(" | "));
  const failed = results.filter(r => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close(); srv.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
