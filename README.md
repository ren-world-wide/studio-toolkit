# Studio Toolkit (Mac app)

The Studio Toolkit as an offline Mac app. It is the same toolkit as the Claude artifact, with the same look, but it needs no internet, no Claude login and no browser storage. Everything is saved in plain files on your Mac.

## Install

1. Open the [Releases page](../../releases) and download **Studio.Toolkit.dmg** from the newest release.
   (Builds without a release are under the [Actions tab](../../actions): open the newest green run and download **Studio-Toolkit-mac** at the bottom.)
2. Open the .dmg and drag **Studio Toolkit** into **Applications**.
3. First launch only, because the app isn't signed with a paid Apple developer account:
   - **macOS 15 (Sequoia) or later:** open the app once. When macOS says it can't check it, click **Done**. Then open **System Settings → Privacy & Security**, scroll down to the message about Studio Toolkit and click **Open Anyway**, then **Open Anyway** again and enter your password.
   - **macOS 13 or 14:** in Applications, **right-click (or Control-click) Studio Toolkit → Open**, then click **Open** in the box that appears.
   - After that it opens normally from the Dock or Launchpad.
   - If macOS ever says the app "is damaged", run this once in Terminal and open it again: `xattr -cr "/Applications/Studio Toolkit.app"`

Needs macOS 13 or later. Works on Apple Silicon and Intel Macs.

## Where your data is

**File → Show Data Folder** opens it in Finder (`~/Library/Application Support/Studio Toolkit`):

| Folder | What's in it |
| --- | --- |
| `data/` | Projects, timers, notes, to-dos, plugins, updates, ideas and edit-mode changes, one JSON file each. Saved the moment you change something. |
| `content/` | The toolkit's JSON files (`protools.json`, `guide.json`, `workflow.json`, `projects.json`) with every edit-mode change written in. Checks removed in edit mode stay in `projects.json` marked `"retired": true` so the time logged on them isn't lost. |
| `backups/` | A copy of `data/` and `content/` taken once a day when the app starts (the newest 30 days are kept), plus a copy before any import. |

- **File → Export Backup…** saves everything in one file you can keep anywhere (iCloud Drive, a USB stick).
- **File → Import Backup…** replaces the app's data with a backup file. The current data is copied to `backups/` first.

## Timer pop-out

In the timer popup, the **⧉** button opens the popup in its own window (also **Window → Timer Pop-out**). It stays on top of other apps, can be dragged to any display by its title bar, and resized from its edges. Its size and position are remembered, and it reopens on launch if it was open when you quit. Ticks, notes and the timer are shared with the main window straight away. **×** or **⧉** in the pop-out closes it, and **Project** brings the main window forward on that project.

It floats over normal and maximised windows. macOS keeps apps in true full screen (the green button) on their own Space, so run Pro Tools maximised rather than full screen if you want the pop-out over it.

## How it's built

- `artifact/` is an exact copy of the live Claude artifact's files.
- `scripts/build-web.py` makes `web/` from it: it bundles the fonts (no Google Fonts), loads `app/shim.js` (which answers the toolkit's database calls from the local store) and applies a few small, exact patches for the pop-out window and for writing edits into the JSON files. A patch that no longer matches stops the build, so a changed artifact can't produce a half-working app.
- `seed/` is the toolkit database as it was when the app was made (your 201 plugins and the plugin updates list; no projects, so you start fresh). It's copied into the data folder on the very first launch only; after that the app never touches it.
- `src-tauri/` is the Tauri 2 app: `store.rs` is the file store (same rules as the artifact db: `update` deep-merges nested objects and keeps `null` tombstones), `lib.rs` has the windows, menus and backups.
- `.github/workflows/build-mac.yml` tests the front end and the store, then builds a universal (Apple Silicon + Intel), ad-hoc signed app on a GitHub macOS runner. Each push to main publishes the build on the Releases page as `app-v<version>`.

### Updating the app from a newer artifact

Copy the artifact's files over `artifact/`, bump `version` in `src-tauri/tauri.conf.json` and `package.json`, commit and push to main. Your data folder is kept when you install the new version.

### Local checks

```sh
python3 scripts/build-web.py                 # build web/
(cd src-tauri && cargo test --lib)           # data store tests
node tests/app_test.js                       # front-end test (needs Playwright)
npx tauri dev                                # run the app on a Mac
```
