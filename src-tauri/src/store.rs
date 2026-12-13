//! Local file store that replaces the Claude artifact database.
//!
//! Layout of the data folder (~/Library/Application Support/Studio Toolkit):
//!   data/<collection>.json   one JSON object per collection: { "<doc id>": { ...doc } }
//!   content/<file>.json      the toolkit's JSON files with every edit-mode change folded in
//!   backups/<date>/          a copy of data/ and content/ taken once a day on launch
//!   ui.json                  small app settings (whether the timer pop-out was open)
//!
//! Semantics match the artifact db the toolkit was written for:
//!   set     replaces the whole document
//!   update  deep-merges nested objects into the existing document (a null value is stored
//!           as null, which is how the toolkit's pjUpd writes its tombstones); the document
//!           must exist
//!   delete  removes the document

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const COLLECTIONS: [&str; 6] = ["plugins", "gear", "updates", "projects", "ideas", "edits"];
pub const CONTENT_FILES: [&str; 4] = ["protools.json", "guide.json", "workflow.json", "projects.json"];
const KEEP_DAILY_BACKUPS: usize = 30;

#[derive(Serialize, Clone)]
pub struct Change {
    pub col: String,
    pub id: String,
    pub doc: Option<Value>,
    pub seq: u64,
}

pub struct Store {
    pub root: PathBuf,
    data: BTreeMap<String, Map<String, Value>>,
    seq: u64,
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}

fn deep_merge(into: &mut Map<String, Value>, from: Map<String, Value>) {
    for (k, v) in from {
        match (into.get_mut(&k), v) {
            (Some(Value::Object(a)), Value::Object(b)) => deep_merge(a, b),
            (_, v) => {
                into.insert(k, v);
            }
        }
    }
}

fn stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d_%H%M%S").to_string()
}

impl Store {
    /// Opens the store. On the very first launch the data folder is filled from `seed`
    /// (the toolkit's database as it was when the app was built).
    pub fn open(root: PathBuf, seed: impl Fn(&str) -> Option<Vec<u8>>) -> Result<Self, String> {
        let data_dir = root.join("data");
        let first_run = !data_dir.exists();
        fs::create_dir_all(&data_dir).map_err(|e| format!("Can't create {}: {e}", data_dir.display()))?;
        let mut data = BTreeMap::new();
        for col in COLLECTIONS {
            let path = data_dir.join(format!("{col}.json"));
            let docs = if path.exists() {
                let text = fs::read(&path).map_err(|e| format!("Can't read {}: {e}", path.display()))?;
                match serde_json::from_slice::<Map<String, Value>>(&text) {
                    Ok(m) => m,
                    Err(e) => {
                        // Never silently drop data: keep the unreadable file next to the new one.
                        let keep = data_dir.join(format!("{col}.unreadable-{}.json", stamp()));
                        let _ = fs::rename(&path, &keep);
                        eprintln!("{} was unreadable ({e}); kept as {}", path.display(), keep.display());
                        Map::new()
                    }
                }
            } else if first_run {
                seed(col)
                    .and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok())
                    .unwrap_or_default()
            } else {
                Map::new()
            };
            data.insert(col.to_string(), docs);
        }
        let store = Store { root, data, seq: 0 };
        if first_run {
            for col in COLLECTIONS {
                store.save(col)?;
            }
        }
        Ok(store)
    }

    pub fn snapshot(&self) -> Value {
        json!(self.data)
    }

    fn save(&self, col: &str) -> Result<(), String> {
        let path = self.root.join("data").join(format!("{col}.json"));
        let bytes = serde_json::to_vec_pretty(&self.data[col]).map_err(|e| e.to_string())?;
        write_atomic(&path, &bytes).map_err(|e| format!("Couldn't save {}: {e}", path.display()))
    }

    pub fn write(&mut self, col: &str, id: &str, op: &str, data: Value) -> Result<Change, String> {
        if !COLLECTIONS.contains(&col) {
            return Err(format!("Unknown collection {col}"));
        }
        if id.is_empty() || id.contains('/') {
            return Err(format!("Bad document id {id:?}"));
        }
        let docs = self.data.get_mut(col).expect("known collection");
        let before = docs.get(id).cloned();
        match op {
            "set" => match data {
                Value::Object(m) => {
                    docs.insert(id.to_string(), Value::Object(m));
                }
                _ => return Err("set needs an object".into()),
            },
            "update" => {
                let Value::Object(m) = data else { return Err("update needs an object".into()) };
                match docs.get_mut(id) {
                    Some(Value::Object(doc)) => deep_merge(doc, m),
                    _ => return Err(format!("No document to update: {col}/{id}")),
                }
            }
            "delete" => {
                docs.remove(id);
            }
            _ => return Err(format!("Unknown operation {op}")),
        }
        if let Err(e) = self.save(col) {
            // Keep memory and disk in step: undo the change if it couldn't be written.
            let docs = self.data.get_mut(col).expect("known collection");
            match before {
                Some(v) => docs.insert(id.to_string(), v),
                None => docs.remove(id),
            };
            return Err(e);
        }
        self.seq += 1;
        Ok(Change {
            col: col.into(),
            id: id.into(),
            doc: self.data[col].get(id).cloned(),
            seq: self.seq,
        })
    }

    pub fn write_content(&self, name: &str, text: &str) -> Result<(), String> {
        if !CONTENT_FILES.contains(&name) {
            return Err(format!("Unknown content file {name}"));
        }
        serde_json::from_str::<Value>(text).map_err(|e| format!("{name} is not valid JSON: {e}"))?;
        let path = self.root.join("content").join(name);
        write_atomic(&path, text.as_bytes()).map_err(|e| format!("Couldn't save {}: {e}", path.display()))
    }

    /// Everything needed to restore the app: the database and the edited JSON files.
    pub fn export(&self) -> Result<Vec<u8>, String> {
        let mut content = Map::new();
        for name in CONTENT_FILES {
            if let Ok(text) = fs::read_to_string(self.root.join("content").join(name)) {
                if let Ok(v) = serde_json::from_str::<Value>(&text) {
                    content.insert(name.into(), v);
                }
            }
        }
        let out = json!({
            "app": "studio-toolkit",
            "format": 1,
            "exportedAt": chrono::Local::now().to_rfc3339(),
            "collections": self.data,
            "content": content,
        });
        serde_json::to_vec_pretty(&out).map_err(|e| e.to_string())
    }

    /// Replaces the database with a backup file. The current data is copied to
    /// backups/before-import-<time> first.
    pub fn import(&mut self, bytes: &[u8]) -> Result<(), String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|e| format!("That file isn't valid JSON: {e}"))?;
        if v.get("app").and_then(Value::as_str) != Some("studio-toolkit") {
            return Err("That file isn't a Studio Toolkit backup.".into());
        }
        let Some(cols) = v.get("collections").and_then(Value::as_object) else {
            return Err("The backup has no data in it.".into());
        };
        let mut next = BTreeMap::new();
        for col in COLLECTIONS {
            let docs = match cols.get(col) {
                Some(Value::Object(m)) => m.clone(),
                None | Some(Value::Null) => Map::new(),
                Some(_) => return Err(format!("The backup's {col} data is damaged.")),
            };
            next.insert(col.to_string(), docs);
        }
        self.backup_to(&self.root.join("backups").join(format!("before-import-{}", stamp())))?;
        self.data = next;
        for col in COLLECTIONS {
            self.save(col)?;
        }
        self.seq += 1;
        Ok(())
    }

    fn backup_to(&self, dir: &Path) -> Result<(), String> {
        for sub in ["data", "content"] {
            let from = self.root.join(sub);
            let Ok(entries) = fs::read_dir(&from) else { continue };
            let to = dir.join(sub);
            fs::create_dir_all(&to).map_err(|e| e.to_string())?;
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) == Some("json") {
                    fs::copy(&p, to.join(e.file_name())).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }

    /// Once a day (on launch) copy the data to backups/<date>, keeping the newest 30 days.
    pub fn daily_backup(&self) {
        let dir = self.root.join("backups");
        let today = dir.join(chrono::Local::now().format("%Y-%m-%d").to_string());
        if today.exists() {
            return;
        }
        if let Err(e) = self.backup_to(&today) {
            eprintln!("Daily backup failed: {e}");
            return;
        }
        let mut days: Vec<PathBuf> = fs::read_dir(&dir)
            .map(|r| {
                r.flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.is_dir()
                            && p.file_name()
                                .and_then(|n| n.to_str())
                                .is_some_and(|n| n.len() == 10 && n.as_bytes()[4] == b'-')
                    })
                    .collect()
            })
            .unwrap_or_default();
        days.sort();
        while days.len() > KEEP_DAILY_BACKUPS {
            let _ = fs::remove_dir_all(days.remove(0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("st-test-{}-{}", std::process::id(), stamp()));
        let _ = fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn seed_set_update_delete_roundtrip() {
        let root = tmp();
        let mut s = Store::open(root.clone(), |c| {
            (c == "plugins").then(|| br#"{"a":{"name":"A"}}"#.to_vec())
        })
        .unwrap();
        assert_eq!(s.snapshot()["plugins"]["a"]["name"], "A");

        s.write("projects", "p1", "set", json!({"name":"P","checks":{"x":"t1"},"timer":{"acc":5}})).unwrap();
        // deep merge: nested keys merge, nulls are kept as tombstones
        let ch = s.write("projects", "p1", "update", json!({"checks":{"y":"t2","x":null},"timer":{"start":null}})).unwrap();
        let d = ch.doc.unwrap();
        assert_eq!(d["checks"], json!({"x":null,"y":"t2"}));
        assert_eq!(d["timer"], json!({"acc":5,"start":null}));
        assert_eq!(d["name"], "P");
        // arrays replace
        s.write("projects", "p1", "update", json!({"scope":["a"]})).unwrap();
        s.write("projects", "p1", "update", json!({"scope":["b"]})).unwrap();
        // update of a missing doc fails
        assert!(s.write("projects", "nope", "update", json!({"a":1})).is_err());
        assert!(s.write("bogus", "x", "set", json!({})).is_err());

        // reopen from disk: same data, no reseed
        let s2 = Store::open(root.clone(), |_| Some(br#"{"zz":{}}"#.to_vec())).unwrap();
        assert_eq!(s2.snapshot()["projects"]["p1"]["scope"], json!(["b"]));
        assert!(s2.snapshot()["plugins"].get("zz").is_none());

        // export / import
        let bytes = s2.export().unwrap();
        let mut s3 = Store::open(root.clone(), |_| None).unwrap();
        s3.write("projects", "p1", "delete", Value::Null).unwrap();
        assert!(s3.snapshot()["projects"].get("p1").is_none());
        s3.import(&bytes).unwrap();
        assert_eq!(s3.snapshot()["projects"]["p1"]["name"], "P");
        assert!(s3.import(b"{\"app\":\"other\"}").is_err());

        s3.write_content("guide.json", "[1,2]").unwrap();
        assert!(s3.write_content("guide.json", "nope").is_err());
        assert!(s3.write_content("../x.json", "[]").is_err());
        s3.daily_backup();
        let _ = fs::remove_dir_all(&root);
    }
}
