//! Project folders & art (D065): a project shows its real folders, but only inside roots the owner allowed: its git
//! repo, its Book of Secrets folder, and folders the owner linked to it on purpose (concept art, lore...). Listing is
//! one level at a time, bounded, and skips build output and secret-looking names. Nothing leaves this PC unless the
//! owner shares one file to a team workspace, which goes through the hub's normal media permissions.
use crate::hub_client::{sha256_hex, HubState};
use crate::util::{mtime_secs, rows};
use crate::{db, AppState};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::State;

type R<T> = Result<T, String>;
const KEY: &str = "project_assets";
pub const CATEGORIES: &[(&str, &str)] = &[
    ("website", "Website"), ("concept-art", "Concept Art"), ("lore", "Lore"), ("characters", "Characters"),
    ("media", "Media"), ("boards", "Boards"), ("production", "Production"), ("other", "Other"),
];
// Skipped unless the owner asks for everything in a folder: dependencies, caches and generated output.
const HEAVY: &[&str] = &["node_modules", "target", "dist", "build", "out", ".next", ".cache", "cache", "__pycache__", ".venv", "venv", "coverage", ".turbo", "dist-board", "target-hub"];
const MAX_ENTRIES: usize = 500;
pub const MAX_FILE: u64 = 25 * 1024 * 1024;

pub fn secretish(name: &str) -> bool {
    let n = name.to_lowercase();
    n == ".env" || n.starts_with(".env.") || n.ends_with(".pem") || n.ends_with(".key") || n.ends_with(".pfx") || n.ends_with(".p12")
        || ["password", "credential", "token", "api key", "apikey", "api_key", "seed phrase", "private key", "id_rsa", "id_ed25519"].iter().any(|w| n.contains(w))
}

/// The bytes are what the name says: images by their signature, SVG by its tag, PDF by its header. Other kinds
/// (video, audio, PSD...) pass as files and are never rendered as images.
pub fn content_ok(name: &str, b: &[u8]) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => b.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => b.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a"),
        "webp" => b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP",
        "svg" => std::str::from_utf8(&b[..b.len().min(4096)]).map(|s| s.trim_start_matches('\u{feff}').trim_start().starts_with('<') && s.contains("<svg")).unwrap_or(false),
        "pdf" => b.starts_with(b"%PDF-"),
        "psd" => b.starts_with(b"8BPS"),
        _ => true,
    }
}

fn config(c: &rusqlite::Connection) -> Value {
    db::setting(c, KEY).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

struct Root { id: String, kind: &'static str, label: String, category: String, path: PathBuf }

fn roots_of(st: &State<AppState>, project: &str) -> R<(Value, Vec<Root>)> {
    let c = st.db.lock().map_err(|_| "database lock poisoned")?;
    let p = rows(&c, "SELECT name, repo_path, vault_dir FROM projects WHERE id = ?1", [project])?.into_iter().next().ok_or("unknown project")?;
    let cfg = config(&c)[project].clone();
    let mut out = Vec::new();
    if let Some(r) = p["repo_path"].as_str() {
        out.push(Root { id: "repo".into(), kind: "repo", label: "Source repository".into(), category: "website".into(), path: r.into() });
    }
    if let Some(v) = p["vault_dir"].as_str().filter(|v| Some(*v) != p["repo_path"].as_str()) {
        out.push(Root { id: "vault".into(), kind: "vault", label: "Book of Secrets".into(), category: "lore".into(), path: v.into() });
    }
    for (i, f) in cfg["folders"].as_array().into_iter().flatten().enumerate() {
        let (Some(path), Some(label)) = (f["path"].as_str(), f["label"].as_str()) else { continue };
        out.push(Root { id: format!("f{i}"), kind: "linked", label: label.into(), category: f["category"].as_str().unwrap_or("other").into(), path: path.into() });
    }
    Ok((json!({ "name": p["name"], "site": cfg["site"] }), out))
}

/// `rel` inside `root`: plain segments only, nothing hidden, heavy or secret-looking on the way, and (after links are
/// resolved) still inside the root.
pub fn resolve(root: &Path, rel: &str, all: bool) -> R<PathBuf> {
    let base = root.canonicalize().map_err(|_| "That folder isn't on this PC.")?;
    if rel.is_empty() {
        return Ok(base);
    }
    let mut p = base.clone();
    for s in rel.split('/') {
        let low = s.to_ascii_lowercase();
        if s.is_empty() || s == "." || s == ".." || s.contains(['\\', ':']) || s.starts_with('.') || secretish(s) || (!all && HEAVY.contains(&low.as_str())) {
            return Err("That path isn't available here.".into());
        }
        p.push(s);
    }
    let p = p.canonicalize().map_err(|_| "That file or folder is gone.")?;
    if !p.starts_with(&base) {
        return Err("That path isn't available here.".into());
    }
    Ok(p)
}

/// One folder level, folders first, at most MAX_ENTRIES. Never reads file contents.
pub fn list(dir: &Path, all: bool) -> Value {
    let (mut dirs, mut files, mut skipped) = (Vec::new(), Vec::new(), 0usize);
    let Ok(rd) = std::fs::read_dir(dir) else { return json!({ "entries": [], "skipped": 0, "truncated": false }) };
    for e in rd.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let low = n.to_ascii_lowercase();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if n.starts_with('.') || secretish(&n) || low == "desktop.ini" || low == "thumbs.db" || (is_dir && !all && HEAVY.contains(&low.as_str())) {
            skipped += 1;
            continue;
        }
        if is_dir {
            dirs.push(json!({ "name": n, "dir": true }));
        } else {
            let md = e.metadata().ok();
            files.push(json!({ "name": n, "dir": false, "size": md.as_ref().map_or(0, |m| m.len()), "mtime": mtime_secs(&e.path()) }));
        }
    }
    let key = |v: &Value| v["name"].as_str().unwrap_or("").to_lowercase();
    dirs.sort_by_key(key);
    files.sort_by_key(key);
    let total = dirs.len() + files.len();
    let entries: Vec<Value> = dirs.into_iter().chain(files).take(MAX_ENTRIES).collect();
    json!({ "entries": entries, "skipped": skipped, "truncated": total > MAX_ENTRIES })
}

/// Images under a folder, counted with a budget (for "what's here" on home): (images, files seen, capped).
fn count_images(dir: &Path, budget: &mut usize, n: &mut (usize, usize)) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if *budget == 0 { return; }
        *budget -= 1;
        let name = e.file_name().to_string_lossy().to_lowercase();
        if name.starts_with('.') || secretish(&name) { continue; }
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            if !HEAVY.contains(&name.as_str()) { count_images(&e.path(), budget, n); }
        } else {
            n.1 += 1;
            if [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".psd"].iter().any(|x| name.ends_with(x)) { n.0 += 1; }
        }
    }
}

fn root_of<'a>(rs: &'a [Root], id: &str) -> R<&'a Root> {
    rs.iter().find(|r| r.id == id).ok_or_else(|| "That folder isn't linked to this project.".into())
}

fn github(repo: &Path) -> Option<String> {
    let o = crate::util::run("git", &["remote", "get-url", "origin"], Some(repo), std::time::Duration::from_secs(5)).ok()?;
    let u = o.stdout.trim().trim_end_matches(".git").to_string();
    // Only a plain https GitHub address is shown; credentials in a remote URL never are.
    (u.starts_with("https://github.com/") && !u.contains('@')).then_some(u)
}

#[tauri::command(async)]
pub fn assets_get(st: State<AppState>, project: String) -> R<Value> {
    let (meta, rs) = roots_of(&st, &project)?;
    let gh = rs.iter().find(|r| r.kind == "repo").and_then(|r| github(&r.path));
    let list: Vec<Value> = rs.iter().map(|r| json!({ "id": r.id, "kind": r.kind, "label": r.label, "category": r.category, "path": r.path.display().to_string(), "exists": r.path.is_dir() })).collect();
    Ok(json!({ "name": meta["name"], "site": meta["site"], "github": gh, "roots": list, "categories": CATEGORIES.iter().map(|(k, l)| json!([k, l])).collect::<Vec<_>>() }))
}

/// Owner's links for a project: an optional website address and folders, each a real folder on this PC.
#[tauri::command(async)]
pub fn assets_set(st: State<AppState>, project: String, site: Option<String>, folders: Vec<Value>) -> R<()> {
    let site = site.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(s) = &site {
        let u = tauri::Url::parse(s).map_err(|_| "The website address isn't a valid URL.")?;
        if !matches!(u.scheme(), "http" | "https") || u.host_str().map_or(true, str::is_empty) || s.len() > 200 {
            return Err("The website address must be an http(s) link.".into());
        }
    }
    if folders.len() > 20 {
        return Err("At most 20 linked folders per project.".into());
    }
    let mut clean = Vec::new();
    for f in &folders {
        let label = f["label"].as_str().unwrap_or("").trim();
        let path = f["path"].as_str().unwrap_or("").trim().trim_matches('"');
        let cat = f["category"].as_str().unwrap_or("other");
        if label.is_empty() || label.chars().count() > 60 || label.chars().any(char::is_control) {
            return Err("Each folder needs a short name (up to 60 characters).".into());
        }
        if !CATEGORIES.iter().any(|(k, _)| *k == cat) {
            return Err(format!("Unknown category {cat}."));
        }
        let p = Path::new(path);
        if !p.is_absolute() || !p.is_dir() {
            return Err(format!("{label}: that folder doesn't exist on this PC."));
        }
        if p.parent().is_none() || p.components().count() < 3 {
            return Err(format!("{label}: link a project folder, not a whole drive."));
        }
        clean.push(json!({ "label": label, "category": cat, "path": p.display().to_string() }));
    }
    let c = st.db.lock().map_err(|_| "database lock poisoned")?;
    if rows(&c, "SELECT id FROM projects WHERE id = ?1", [&project])?.is_empty() {
        return Err("unknown project".into());
    }
    let mut cfg = config(&c);
    cfg[&project] = json!({ "site": site, "folders": clean });
    db::set_setting(&c, KEY, &cfg).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn assets_list(st: State<AppState>, project: String, root: String, rel: String, all: Option<bool>) -> R<Value> {
    let (_, rs) = roots_of(&st, &project)?;
    let all = all.unwrap_or(false);
    Ok(list(&resolve(&root_of(&rs, &root)?.path, &rel, all)?, all))
}

/// A file's bytes as a data URL for previews (images and PDFs only; the page downsizes thumbnails itself).
#[tauri::command(async)]
pub fn assets_read(st: State<AppState>, project: String, root: String, rel: String) -> R<String> {
    let (_, rs) = roots_of(&st, &project)?;
    let p = resolve(&root_of(&rs, &root)?.path, &rel, true)?;
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mime = crate::hub_client::mime(&name);
    if !(mime.starts_with("image/") || mime == "application/pdf") || !p.is_file() {
        return Err("No preview for this kind of file.".into());
    }
    if p.metadata().map_or(true, |m| m.len() > MAX_FILE) {
        return Err("Too large to preview here (over 25 MB).".into());
    }
    let b = std::fs::read(&p).map_err(|e| e.to_string())?;
    if !content_ok(&name, &b) {
        return Err("This file's contents don't match its type.".into());
    }
    Ok(format!("data:{mime};base64,{}", crate::hub_client::b64_encode(&b)))
}

#[tauri::command(async)]
pub fn assets_open(st: State<AppState>, project: String, root: String, rel: String) -> R<()> {
    let (_, rs) = roots_of(&st, &project)?;
    let p = resolve(&root_of(&rs, &root)?.path, &rel, true)?;
    let mut cmd = std::process::Command::new("explorer");
    if p.is_file() { cmd.arg(format!("/select,{}", p.display())); } else { cmd.arg(&p); }
    cmd.spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// The owner deliberately shares one local file to a team workspace as media. The record says where it came from
/// (project › linked folder › path inside it), never where that folder is on this PC. The same bytes twice are refused.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn assets_share(st: State<AppState>, h: State<HubState>, project: String, root: String, rel: String, workspace: String, hub_project: String, folder: Option<String>, tags: Option<Vec<String>>) -> R<String> {
    let (meta, rs) = roots_of(&st, &project)?;
    let r = root_of(&rs, &root)?;
    let p = resolve(&r.path, &rel, true)?;
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !p.is_file() || p.metadata().map_or(true, |m| m.len() > MAX_FILE) {
        return Err("Only files up to 25 MB can be shared.".into());
    }
    let b = std::fs::read(&p).map_err(|e| e.to_string())?;
    if !content_ok(&name, &b) {
        return Err("This file's contents don't match its type, so it wasn't shared.".into());
    }
    if let Some(n) = h.client.media_by_sha(&workspace, &sha256_hex(&b)) {
        return Err(format!("Already in this workspace as \"{n}\"."));
    }
    let mut f = json!({ "name": name.chars().take(200).collect::<String>(),
        "source": format!("{} › {} › {}", meta["name"].as_str().unwrap_or(""), r.label, rel).chars().take(300).collect::<String>() });
    if let Some(d) = folder.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()) { f["folder"] = json!(d.chars().take(80).collect::<String>()); }
    let tags = crate::hub_client::clean_tags(tags.unwrap_or_default());
    if !tags.is_empty() { f["tags"] = json!(tags); }
    let id = h.client.publish_file(&workspace, &hub_project, "media", &b, f)?;
    h.wake();
    Ok(id)
}

/// What each project of a world holds, for home's "what's here": its website, repo and linked folders by category,
/// with a bounded image count per folder (at most 4000 entries looked at per folder).
#[tauri::command(async)]
pub fn assets_overview(st: State<AppState>, projects: Vec<String>) -> R<Vec<Value>> {
    let mut out = Vec::new();
    for id in projects.iter().take(40) {
        let Ok((meta, rs)) = roots_of(&st, id) else { continue };
        let folders: Vec<Value> = rs.iter().filter(|r| r.kind == "linked").map(|r| {
            let (mut budget, mut n) = (4000usize, (0usize, 0usize));
            if r.path.is_dir() { count_images(&r.path, &mut budget, &mut n); }
            json!({ "root": r.id, "label": r.label, "category": r.category, "exists": r.path.is_dir(), "images": n.0, "files": n.1, "capped": budget == 0 })
        }).collect();
        out.push(json!({ "project": id, "name": meta["name"], "site": meta["site"], "repo": rs.iter().any(|r| r.kind == "repo"), "vault": rs.iter().any(|r| r.kind == "vault"), "folders": folders }));
    }
    Ok(out)
}

/// Globe nodes for a world (owner 2026-12-02: "show more of the folders inside as the nodes, and files such as concept
/// art"): each linked folder, its sub-folders two levels down (at most 8 per folder) and up to 6 images per folder.
/// Bounded: at most 220 nodes per call, nothing read but folder listings.
pub fn tree(roots: &[(String, String, PathBuf)], cap: usize) -> Vec<Value> {
    let mut out = Vec::new();
    for (project, root, path) in roots {
        if out.len() >= cap || !path.is_dir() { continue; }
        let rid = format!("asset:{project}|{root}|");
        out.push(json!({ "id": rid, "parent": project, "project": project, "root": root, "rel": "", "kind": "folder" }));
        let mut queue = vec![(String::new(), rid.clone(), 0usize)];
        while let Some((rel, pid, depth)) = queue.pop() {
            let dir = if rel.is_empty() { path.clone() } else { path.join(&rel) };
            let l = list(&dir, false);
            let mut dirs = 0;
            let mut files = 0;
            for e in l["entries"].as_array().into_iter().flatten() {
                if out.len() >= cap { break; }
                let n = e["name"].as_str().unwrap_or("");
                let r = if rel.is_empty() { n.to_string() } else { format!("{rel}/{n}") };
                let id = format!("asset:{project}|{root}|{r}");
                if e["dir"] == true {
                    if depth >= 2 || dirs >= 8 { continue; }
                    dirs += 1;
                    out.push(json!({ "id": id, "parent": pid, "project": project, "root": root, "rel": r, "name": n, "kind": "folder" }));
                    queue.insert(0, (r, id, depth + 1)); // breadth first: every folder before the deeper ones
                } else if files < 6 && [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".psd"].iter().any(|x| n.to_lowercase().ends_with(x)) {
                    files += 1;
                    out.push(json!({ "id": id, "parent": pid, "project": project, "root": root, "rel": r, "name": n, "kind": "file" }));
                }
            }
        }
    }
    out
}

#[tauri::command(async)]
pub fn assets_tree(st: State<AppState>, projects: Vec<String>) -> R<Vec<Value>> {
    let mut roots = Vec::new();
    let mut labels = std::collections::HashMap::new();
    for id in projects.iter().take(60) {
        let Ok((_, rs)) = roots_of(&st, id) else { continue };
        for r in rs.into_iter().filter(|r| r.kind == "linked") {
            labels.insert(format!("asset:{id}|{}|", r.id), (r.label.clone(), r.category.clone()));
            roots.push((id.clone(), r.id, r.path));
        }
    }
    let mut t = tree(&roots, 220);
    for n in &mut t {
        if let Some((l, c)) = n["id"].as_str().and_then(|i| labels.get(i)) {
            n["name"] = json!(l);
            n["category"] = json!(c);
        }
    }
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside_and_skip_private_or_heavy_folders() {
        let d = std::env::temp_dir().join(format!("ptcc-assets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for sub in ["art/chars", "node_modules/x", ".git"] { std::fs::create_dir_all(d.join(sub)).unwrap(); }
        std::fs::write(d.join("art/chars/hero.png"), b"\x89PNG\r\n\x1a\nxx").unwrap();
        std::fs::write(d.join("art/.env"), b"K=1").unwrap();
        std::fs::write(d.join("art/api token.txt"), b"x").unwrap();
        std::fs::write(d.join("art/notes.md"), b"x").unwrap();
        assert!(resolve(&d, "art/chars/hero.png", false).unwrap().ends_with("hero.png"));
        for bad in ["../x", "art/../..", "art\\chars", "C:/Windows", "art/.env", "art/api token.txt", ".git", "node_modules/x", "art//chars"] {
            assert!(resolve(&d, bad, false).is_err(), "{bad}");
        }
        assert!(resolve(&d, "node_modules/x", true).is_ok());
        let l = list(&d.join("art"), false);
        let names: Vec<&str> = l["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["chars", "notes.md"]);
        assert_eq!(l["skipped"], 2);
        let top = list(&d, false);
        assert_eq!(top["entries"].as_array().unwrap().len(), 1); // art; node_modules and .git skipped
        assert_eq!(list(&d, true)["entries"].as_array().unwrap().len(), 2);
        let t = tree(&[("p".into(), "f0".into(), d.clone())], 50);
        let ids: Vec<&str> = t.iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["asset:p|f0|", "asset:p|f0|art", "asset:p|f0|art/chars", "asset:p|f0|art/chars/hero.png"]);
        assert_eq!(t[3]["parent"], "asset:p|f0|art/chars");
        let (mut budget, mut n) = (100, (0, 0));
        count_images(&d, &mut budget, &mut n);
        assert_eq!(n, (1, 2));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn contents_must_match_the_name() {
        assert!(content_ok("a.png", b"\x89PNG\r\n\x1a\n..."));
        assert!(!content_ok("a.png", b"<html>"));
        assert!(content_ok("a.JPG", &[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(content_ok("a.svg", b"\xef\xbb\xbf <?xml version=\"1.0\"?><svg></svg>"));
        assert!(!content_ok("a.svg", b"hello"));
        assert!(content_ok("a.webp", b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!content_ok("a.pdf", b"PK\x03\x04"));
        assert!(content_ok("a.mp4", b"anything"));
    }
}
