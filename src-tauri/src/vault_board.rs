//! BOARDS B6 (D063): Book of Secrets links. A board item can point at a vault note (`ptcc-note:<path in the vault>`),
//! which opens on a PC whose vault has it; a board can be saved into a project's vault folder as a PNG plus a Markdown
//! note, after the app shows exactly what will be written. Only ever creates new files in `<project vault folder>/Boards`.
use crate::util::{mtime_secs, under};
use crate::{registry, AppState};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::State;

type R<T> = Result<T, String>;

fn vault(st: &State<AppState>) -> R<PathBuf> {
    let c = st.db.lock().map_err(|_| "database lock poisoned")?;
    registry::Config::load(&c).vault.filter(|v| v.is_dir()).ok_or_else(|| "No Book of Secrets vault on this PC.".into())
}

// Media and app folders hold no notes worth linking; secret-looking files are never offered.
const SKIP_DIRS: &[&str] = &["66 MEDIA ARCHIVE", "node_modules"];
fn secretish(name: &str) -> bool {
    let n = name.to_lowercase();
    ["password", "credential", "token", "api key", "apikey", "api_key", ".env", "seed phrase", "private key"].iter().any(|w| n.contains(w))
}

/// Vault notes whose path holds every word of `q`, at most 40. Most relevant first: notes in the board's own project
/// folder (`near`, vault-relative), then notes whose file name has the words, then the newest.
pub fn find_notes(root: &Path, q: &str, near: Option<&str>) -> Vec<Value> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<(i64, String)>, budget: &mut usize) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            if *budget == 0 { return; }
            *budget -= 1;
            let n = e.file_name().to_string_lossy().into_owned();
            let p = e.path();
            if n.starts_with('.') || SKIP_DIRS.contains(&n.as_str()) { continue; }
            if p.is_dir() { walk(root, &p, out, budget); continue; }
            if !n.to_lowercase().ends_with(".md") || secretish(&n) { continue; }
            let rel = p.strip_prefix(root).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            out.push((mtime_secs(&p).unwrap_or(0), rel));
        }
    }
    let mut all = Vec::new();
    walk(root, root, &mut all, &mut 20_000);
    let words: Vec<String> = q.to_lowercase().split_whitespace().map(String::from).collect();
    all.retain(|(_, rel)| { let l = rel.to_lowercase(); words.iter().all(|w| l.contains(w.as_str())) });
    let near = near.map(|n| format!("{}/", n.trim_end_matches('/').to_lowercase())).filter(|n| n.len() > 1);
    let is_near = |rel: &str| near.as_deref().is_some_and(|n| rel.to_lowercase().starts_with(n));
    let name_hit = |rel: &str| { let f = rel.rsplit('/').next().unwrap_or("").to_lowercase(); !words.is_empty() && words.iter().all(|w| f.contains(w.as_str())) };
    all.sort_by_key(|(t, rel)| (!is_near(rel), !name_hit(rel), -t));
    all.into_iter().take(40).map(|(_, rel)| json!({ "path": rel, "name": rel.rsplit('/').next().unwrap_or("").trim_end_matches(".md"), "near": is_near(&rel) })).collect()
}

/// A note path from a board link, resolved inside the vault (no `..`, no absolute paths, must exist).
pub fn resolve(root: &Path, rel: &str) -> R<PathBuf> {
    let rel = rel.replace('\\', "/");
    if rel.is_empty() || rel.starts_with('/') || rel.contains(':') || rel.split('/').any(|s| s == ".." || s.is_empty()) || !rel.to_lowercase().ends_with(".md") {
        return Err("Not a Book of Secrets note.".into());
    }
    let p = root.join(&rel);
    if !p.is_file() || !under(&p.to_string_lossy(), &root.to_string_lossy()) {
        return Err("That note isn't in this PC's Book of Secrets.".into());
    }
    Ok(p)
}

/// File names a board save writes: `<title> <stamp>.png` / `.md`, with characters Windows refuses removed.
pub fn file_base(title: &str, stamp: &str) -> String {
    // Windows-reserved characters, plus those that would break the note's ![[embed]] or start inline code.
    let t: String = title.chars().map(|c| if r#"<>:"/\|?*`[]#^"#.contains(c) || c.is_control() { ' ' } else { c }).collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = t.trim_matches('.').chars().take(80).collect();
    format!("{} {stamp}", if t.is_empty() { "Board" } else { &t })
}

/// The two files a save makes; refused if either is already there.
pub fn new_paths(dir: &Path, base: &str) -> R<(PathBuf, PathBuf)> {
    let (pp, mp) = (dir.join(format!("{base}.png")), dir.join(format!("{base}.md")));
    if pp.exists() || mp.exists() {
        return Err(format!("{base} is already in the Book of Secrets; nothing was replaced."));
    }
    Ok((pp, mp))
}

/// Writes both files, refusing to replace anything. Returns the two full paths.
pub fn write_new(dir: &Path, base: &str, png: &[u8], md: &str) -> R<Vec<String>> {
    use std::io::Write;
    let (pp, mp) = new_paths(dir, base)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let mut out = Vec::new();
    for (p, bytes) in [(&pp, png), (&mp, md.as_bytes())] {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(p).map_err(|e| format!("Couldn't write {}: {e}", p.display()))?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        out.push(p.display().to_string());
    }
    Ok(out)
}

/// The vault folder a project's boards go to: `<its vault folder>/Boards`, only for a project inside the vault.
fn boards_dir(st: &State<AppState>, project: &str) -> R<(String, PathBuf)> {
    let root = vault(st)?;
    let c = st.db.lock().map_err(|_| "database lock poisoned")?;
    let (name, dir): (String, Option<String>) = c
        .query_row("SELECT name, vault_dir FROM projects WHERE id=?1", [project], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| "Pick a project.")?;
    let dir = dir.filter(|d| under(d, &root.to_string_lossy()) && Path::new(d).is_dir()).ok_or_else(|| format!("{name} has no folder in the Book of Secrets."))?;
    Ok((name, Path::new(&dir).join("Boards")))
}

#[tauri::command(async)]
pub fn vault_notes(st: State<AppState>, q: String, near: Option<String>) -> R<Vec<Value>> {
    let root = vault(&st)?;
    // `near`: the local project whose vault folder this board belongs to.
    let dir = near.and_then(|id| boards_dir(&st, &id).ok()).and_then(|(_, d)| d.parent()?.strip_prefix(&root).ok().map(|r| r.to_string_lossy().replace('\\', "/")));
    Ok(find_notes(&root, &q, dir.as_deref()))
}

#[tauri::command(async)]
pub fn vault_note_open(st: State<AppState>, path: String) -> R<()> {
    let p = resolve(&vault(&st)?, &path)?;
    std::process::Command::new("explorer").arg(&p).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Projects whose boards can be saved into the vault: those with a vault folder.
#[tauri::command(async)]
pub fn vault_board_targets(st: State<AppState>) -> R<Vec<Value>> {
    let root = vault(&st)?.to_string_lossy().into_owned();
    let c = st.db.lock().map_err(|_| "database lock poisoned")?;
    let mut s = c.prepare("SELECT id, name, vault_dir FROM projects WHERE vault_dir IS NOT NULL AND coalesce(hidden,0)=0 ORDER BY name COLLATE NOCASE").map_err(|e| e.to_string())?;
    let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))).map_err(|e| e.to_string())?;
    Ok(rows.flatten().filter(|(_, _, d)| under(d, &root)).map(|(id, name, d)| json!({ "id": id, "name": name, "dir": format!("{d}\\Boards") })).collect())
}

/// Saves a board into the project's vault folder (the preview showed these names and this text). `dry` only returns
/// the two paths it would write, for the preview.
#[tauri::command(async)]
pub fn vault_board_save(st: State<AppState>, project: String, title: String, stamp: String, png: String, md: String, dry: bool) -> R<Vec<String>> {
    if !stamp.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ' ') || stamp.len() > 20 {
        return Err("bad stamp".into());
    }
    let (_, dir) = boards_dir(&st, &project)?;
    if dry {
        let (pp, mp) = new_paths(&dir, &file_base(&title, &stamp))?;
        return Ok(vec![pp.display().to_string(), mp.display().to_string()]);
    }
    let bytes = crate::hub_client::b64_decode(png.split_once(',').map_or(png.as_str(), |(_, b)| b))?;
    if !bytes.starts_with(b"\x89PNG") { return Err("The board picture isn't a PNG.".into()); }
    if md.len() > 512 * 1024 { return Err("The note is too long.".into()); }
    write_new(&dir, &file_base(&title, &stamp), &bytes, &md)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_paths_and_saves_stay_safe() {
        let root = std::env::temp_dir().join(format!("ptcc-vb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("02 Projects/Fly")).unwrap();
        std::fs::create_dir_all(root.join("66 MEDIA ARCHIVE")).unwrap();
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        for f in ["02 Projects/Fly/Shot list.md", "02 Projects/Fly/api keys.md", "66 MEDIA ARCHIVE/x.md", ".obsidian/y.md", "README.md"] {
            std::fs::write(root.join(f), "x").unwrap();
        }
        let names = |q: &str| find_notes(&root, q, None).iter().map(|v| v["path"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let mut all = names("");
        all.sort();
        assert_eq!(all, ["02 Projects/Fly/Shot list.md", "README.md"], "no media, dot folders or secret-looking notes");
        assert_eq!(names("fly shot"), ["02 Projects/Fly/Shot list.md"]);
        // The board's own project folder first, then file-name matches, then the rest.
        std::fs::create_dir_all(root.join("02 Projects/Other")).unwrap();
        std::fs::write(root.join("02 Projects/Other/Shot notes.md"), "x").unwrap();
        std::fs::write(root.join("02 Projects/Fly/Budget.md"), "x").unwrap();
        let near = |q: &str| find_notes(&root, q, Some("02 Projects/Fly")).iter().map(|v| (v["name"].as_str().unwrap().to_string(), v["near"] == true)).collect::<Vec<_>>();
        let r = near("");
        assert!(r[0].1 && r[1].1 && !r[2].1, "{r:?}");
        assert_eq!(near("shot"), [("Shot list".to_string(), true), ("Shot notes".to_string(), false)]);
        let r = find_notes(&root, "fly", Some("02 Projects/Other"));
        assert_eq!(r.len(), 2, "folder words still match");

        assert!(resolve(&root, "02 Projects/Fly/Shot list.md").is_ok());
        for bad in ["../x.md", "02 Projects/../README.md", "C:/Windows/x.md", "/README.md", "02 Projects/Fly", "missing.md", "02 Projects//Fly/Shot list.md"] {
            assert!(resolve(&root, bad).is_err(), "{bad}");
        }

        assert_eq!(file_base("Pitch: v2 / final?", "2026-12-01 1700"), "Pitch v2 final 2026-12-01 1700");
        assert_eq!(file_base("a `= x` [[b]]", "1"), "a = x b 1");
        assert_eq!(file_base("..", "1"), "Board 1");
        let dir = root.join("02 Projects/Fly/Boards");
        let out = write_new(&dir, "B 1", b"\x89PNG", "# B").unwrap();
        assert_eq!(out.len(), 2);
        assert!(write_new(&dir, "B 1", b"\x89PNG", "# other").is_err(), "never replaces");
        assert_eq!(std::fs::read_to_string(dir.join("B 1.md")).unwrap(), "# B");
        let _ = std::fs::remove_dir_all(&root);
    }
}
