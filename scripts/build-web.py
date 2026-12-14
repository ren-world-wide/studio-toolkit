#!/usr/bin/env python3
"""Build web/ (the app's front end) from the artifact files.

artifact/  exact copy of the live Claude artifact (index.html, *.json, *.png). To update the
           app with a newer artifact, replace these files and rebuild.
app/       Mac app additions: shim.js (local data store in place of the Claude db), app.css
           (timer pop-out window), fonts/ (bundled so it works offline).
seed/      the toolkit database as it was when the app was made; copied into the data folder
           on first launch only.

Every patch below must match exactly once, so a changed artifact fails loudly here instead of
building an app that half works.
"""
import json
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ART, APP, SEED, OUT = ROOT / "artifact", ROOT / "app", ROOT / "seed", ROOT / "web"

HOOK = r"""
/* ---- Mac app (added by scripts/build-web.py; not part of the artifact) ---- */
function tGoMain(id){S.tOpen=false;if(id!=="pin"){S.pjsel=id;S.pjClosed.delete(id);const cur=(p=>p&&curItem(p))(S.projects.find(x=>x.id===id));if(cur){S.pjwfClosed.delete(id+"|"+cur.w.id);S.pjgOpen.add(id+"|"+cur.g.id);S.pjScroll=`[data-pgk="${CSS.escape(id+"|"+cur.g.id)}"]`}}renderTimer();go("projects")}
/* Edit mode changes are also written into the JSON files in the app's data folder
   (content/protools.json, guide.json, workflow.json, projects.json), with every edit folded in.
   Checks removed in edit mode stay in projects.json marked "retired":true, so logged time keeps
   its check. Only the main window writes. */
let appFoldT=null;const appFoldLast={};
function appFoldSoon(){if(!window.APP||APP.popwin||APP.keywin)return;clearTimeout(appFoldT);appFoldT=setTimeout(appFold,600)}
function appFold(){
  if(!S.loaded.edits)return;
  const F={pt:"protools.json",guide:"guide.json",wf:"workflow.json",pj:"projects.json"};
  for(const r in F){
    if(!S.raw[r])continue;
    const o=eClone(S.raw[r]);
    for(const d of S.edits){
      if(!d||!d.k||EROOT[d.k]!==r)continue;
      const t=eTarget(o,d.k,d.s,d.i);if(!t)continue;
      if(d.k==="cg"){const v=d.v||{},hide=v.hide||{};eApplyGroup(t,{...v,hide:{}});for(const it of t.items){delete it.edited;delete it.added;if(hide[it.id])it.retired=true}delete t.gone}
      else Object.assign(t,eClone(d.v||{}));
    }
    const text=JSON.stringify(o);
    if(appFoldLast[r]===text)continue;
    appFoldLast[r]=text;
    APP.writeContent(F[r],text).catch(err=>{appFoldLast[r]=null;console.error("Couldn't save "+F[r],err)});
  }
}
if(window.APP){
  if(APP.popwin){
    S.tOpen=true;
    document.addEventListener("click",e=>{
      const b=e.target.closest&&e.target.closest("button");if(!b)return;const d=b.dataset;
      const stop=()=>{e.preventDefault();e.stopPropagation()};
      if("tclose" in d){stop();APP.closeWin()}
      else if(d.pjjump){stop();APP.toMain("pjjump",d.pjjump.split("|"))}
      else if(d.pjgopen){stop();APP.toMain("pjgopen",d.pjgopen.split("|"))}
    },true);
    document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!S.tPick)e.stopPropagation()},true);
    renderTimer();
  }else if(APP.keywin){
    S.kFloat={...(S.kFloat||{}),on:true};
    renderKF();
  }else{
    APP.listen("main-cmd",e=>{const c=e.payload||{},a=c.args||[];
      if(c.fn==="tgo")tGoMain(a[0]);
      else if(c.fn==="pjjump")pjJump(...a);
      else if(c.fn==="pjgopen")pjGroupOpen(...a)});
  }
}
"""

PATCHES = [
    # Fonts: bundled copies instead of Google Fonts, so the app works offline.
    ('<link rel="preconnect" href="https://fonts.googleapis.com">\n'
     '<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">',
     '<link rel="stylesheet" href="app/fonts/fonts.css">'),
    # The local data store and app styles load before the toolkit's script.
    ('</main>\n\n<script>\n{\n',
     '</main>\n\n<link rel="stylesheet" href="app/app.css">\n<script src="app/shim.js"></script>\n<script>\n{\n'),
    # The popup's ⧉ button opens (or closes) the native pop-out window instead of floating in the page.
    ('else if("tfloat" in d)tFloatToggle();',
     'else if("tfloat" in d){if(window.APP){if(!APP.popwin){S.tOpen=false;renderTimer()}APP.togglePopWin()}else tFloatToggle()}'),
    ('function tCanFloat(){return document.documentElement.clientWidth>600}',
     'function tCanFloat(){if(window.APP)return !APP.popwin;return document.documentElement.clientWidth>600}'),
    ('function tFloating(){return !!(S.tFloat&&S.tFloat.on&&tCanFloat())}',
     'function tFloating(){if(window.APP)return APP.popwin;return !!(S.tFloat&&S.tFloat.on&&tCanFloat())}'),
    ('aria-label="${tFloating()?"Dock the popup under the timer":"Float the popup: move and resize it"}" title="${tFloating()?"Dock under the timer":"Float: move and resize"}"',
     'aria-label="${tFloating()?(window.APP?"Close the pop-out window":"Dock the popup under the timer"):(window.APP?"Pop out into its own window":"Float the popup: move and resize it")}" title="${tFloating()?(window.APP?"Close the pop-out window":"Dock under the timer"):(window.APP?"Pop out into its own window (stays on top, any display)":"Float: move and resize")}"'),
    # In the pop-out window the popup fills the window; the window itself moves and resizes.
    ('function tPlace(){const pan=document.getElementById("tpanel");if(pan.hidden)return;',
     'function tPlace(){const pan=document.getElementById("tpanel");if(pan.hidden)return;'
     'if(window.APP&&APP.popwin){pan.style.left="0px";pan.style.top="0px";pan.style.width=(innerWidth/TSCALE)+"px";pan.style.height=(innerHeight/TSCALE)+"px";pan.style.maxHeight="none";'
     'const ts=pan.querySelector(".tbar .tstats");if(ts){ts.classList.remove("stack");if(ts.scrollWidth>ts.clientWidth+1)ts.classList.add("stack")}return}'),
    ('g.hidden=!(S.tOpen&&tFloating());',
     'g.hidden=!(S.tOpen&&tFloating())||!!(window.APP&&APP.popwin);'),
    ('function start(e,mode,el){if(e.button!==0||!tFloating())return;',
     'function start(e,mode,el){if(e.button!==0||!tFloating())return;if(window.APP&&APP.popwin){if(mode==="move"){e.preventDefault();APP.dragWin()}return}'),
    # The pop-out window always shows the popup.
    ('if(!S.pj||!S.loaded.projects){el.innerHTML="";pan.hidden=true;return}',
     'if(window.APP&&APP.popwin)S.tOpen=true;if(!S.pj||!S.loaded.projects){el.innerHTML="";pan.hidden=true;return}'),
    ('<span class="tn">No current project</span></button>`;pan.hidden=true;return}',
     '<span class="tn">No current project</span></button>`;pan.hidden=true;'
     'if(window.APP&&APP.popwin){pan.hidden=false;pan.innerHTML=`<div class="tbar"><div class="thead"><b>No current project</b><span class="note">Pin a project on the Projects tab to time it</span><button class="xbtn" data-tclose aria-label="Close">×</button></div></div>`;tPlace()}return}'),
    # Popup "Project" button: the main window opens the project (see tGoMain in HOOK).
    ('else if(d.tgo){S.tOpen=false;if(d.tgo!=="pin"){S.pjsel=d.tgo;S.pjClosed.delete(d.tgo);const cur=(p=>p&&curItem(p))(S.projects.find(x=>x.id===d.tgo));if(cur){S.pjwfClosed.delete(d.tgo+"|"+cur.w.id);S.pjgOpen.add(d.tgo+"|"+cur.g.id);S.pjScroll=`[data-pgk="${CSS.escape(d.tgo+"|"+cur.g.id)}"]`}}renderTimer();go("projects")}',
     'else if(d.tgo){if(window.APP&&APP.popwin)APP.toMain("tgo",[d.tgo]);else tGoMain(d.tgo)}'),
    # Keys pop-out: in the app the floating keyboard is its own native window ("keys"), so it can
    # leave the main window like the timer. The keyboard fills that window; drag it by the tab row.
    ('else if("kpop" in d){kfToggle(true)}',
     'else if("kpop" in d){if(window.APP)APP.toggleKeysWin();else kfToggle(true)}'),
    ('function kfOn(){return !!(',
     'function kfOn(){if(window.APP)return !!APP.keywin;return !!('),
    ('function kfClamp(b){',
     'function kfClamp(b){if(window.APP&&APP.keywin){b.x=0;b.y=0;b.w=document.documentElement.clientWidth;b.h=innerHeight;return b}'),
    ('const start=(e,mode,el)=>{if(!kfOn())return;',
     'const start=(e,mode,el)=>{if(!kfOn())return;if(window.APP&&APP.keywin){if(mode==="move"){e.preventDefault();APP.dragWin()}return}'),
    # The keys window gets a close × (styled like the timer pop-out's) in its top right corner.
    ('<button class="xbtn kfdock" data-kfdock aria-label="Put the keyboard back on the page" title="Back on the page">',
     '${window.APP?`<button class="xbtn kfclose" data-kfdock aria-label="Close the keys window" title="Close">×</button>`:`<button class="xbtn kfdock" data-kfdock aria-label="Put the keyboard back on the page" title="Back on the page">'),
    ('stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><div class="kfbody">',
     'stroke-linecap="round" stroke-linejoin="round"/></svg></button>`}</div><div class="kfbody">'),
    ('else if("kfdock" in d)kfToggle(false)});',
     'else if("kfdock" in d){if(window.APP)APP.closeWin();else kfToggle(false)}});'),
    # Edits are folded into the JSON files whenever they change.
    ('  PIX=null;GLX=null;\n}\nfunction eApplyGroup(',
     '  PIX=null;GLX=null;\n  if(typeof appFoldSoon==="function")appFoldSoon();\n}\nfunction eApplyGroup('),
    ('\nroute();\n', '\nroute();\n' + HOOK),
]


def main():
    html = (ART / "index.html").read_text(encoding="utf-8")
    for old, new in PATCHES:
        n = html.count(old)
        if n != 1:
            sys.exit(f"build-web: patch target found {n} times (expected 1):\n  {old[:120]}")
        html = html.replace(old, new)

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    (OUT / "index.html").write_text(html, encoding="utf-8")
    for f in ART.iterdir():
        if f.name != "index.html" and f.suffix in (".json", ".png"):
            shutil.copy2(f, OUT / f.name)
    shutil.copytree(APP, OUT / "app")
    shutil.copytree(SEED, OUT / "seed")
    for f in (OUT / "seed").glob("*.json"):
        json.loads(f.read_text(encoding="utf-8"))  # seed must be valid JSON
    print(f"build-web: wrote {OUT} ({len(PATCHES)} patches)")


if __name__ == "__main__":
    main()
