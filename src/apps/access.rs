//! Things outside the App's own data: folders and hosts the user allowed, and
//! the App's own files. Runs in Grove, never in the sandbox.

use crate::platform::CanonicalPath;
use base64::Engine;
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

const READ_MAX: u64 = 5 << 20;
const FILES_MAX: u64 = 500 << 20;
const LIST_MAX: usize = 5000;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);

/// The real folder behind a path in `app.json`, or why it can't be used.
pub fn resolve_folder(path: &str) -> Result<PathBuf, String> {
    let expanded = PathBuf::from(crate::storage::workspace::expand_tilde(path));
    if !expanded.is_absolute() {
        return Err(format!("{path} must be a full path or start with ~/"));
    }
    let real = expanded
        .canonical()
        .map_err(|_| format!("{path} does not exist"))?;
    if !real.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    let grove = crate::storage::grove_dir();
    let grove = grove.canonical().unwrap_or(grove);
    let home = dirs::home_dir().and_then(|home| home.canonical().ok());
    if real.parent().is_none()
        || home.as_deref().is_some_and(|home| home.starts_with(&real))
        || grove.starts_with(&real)
        || real.starts_with(&grove)
    {
        return Err(format!(
            "{path} is too broad; name the one folder the app needs"
        ));
    }
    Ok(real)
}

/// Whether an App may write in this folder, or show it to other people. Not
/// where settings, keys and programs live: a file there can run by itself or
/// open other things.
pub fn may_open_up(real: &Path) -> Result<(), String> {
    const SYSTEM: &[&str] = &[
        "/System",
        "/Library",
        "/Applications",
        "/usr",
        "/bin",
        "/sbin",
        "/opt",
        "/etc",
        "/private/etc",
    ];
    // Where cloud drives keep their folders.
    const DRIVES: &[&str] = &["Library/Mobile Documents", "Library/CloudStorage"];
    let home = dirs::home_dir().and_then(|home| home.canonical().ok());
    let in_library = home.is_some_and(|home| {
        real.starts_with(home.join("Library"))
            && !DRIVES.iter().any(|drive| {
                let drive = home.join(drive);
                real.starts_with(&drive) && *real != drive
            })
    });
    if in_library || is_hidden(real) || SYSTEM.iter().any(|root| real.starts_with(root)) {
        return Err(format!(
            "{} holds settings or programs; an app can't write there or share it",
            real.display()
        ));
    }
    Ok(())
}

/// Whether some part of the path starts with a dot.
fn is_hidden(path: &Path) -> bool {
    path.components().any(
        |part| matches!(part, Component::Normal(name) if name.to_string_lossy().starts_with('.')),
    )
}

/// Hidden files, such as keys and git's own, are not for people an App is
/// shared with, and not for an App to change. Neither by a link to one.
pub fn refuse_hidden(root: &Path, relative: &str) -> Result<(), String> {
    let root = root.canonical().unwrap_or_else(|_| root.to_path_buf());
    let path = root.join(relative);
    // The nearest thing that is there, for a file about to be made.
    let there = path.ancestors().find_map(|path| path.canonical().ok());
    let led = there.is_some_and(|there| there.strip_prefix(&root).is_ok_and(is_hidden));
    if led || is_hidden(Path::new(relative)) {
        return Err(format!("{relative} is hidden"));
    }
    Ok(())
}

/// Take hidden files and folders out of a list.
pub fn without_hidden(mut entries: Value) -> Value {
    if let Some(list) = entries.as_array_mut() {
        list.retain(|entry| !entry["name"].as_str().unwrap_or(".").starts_with('.'));
    }
    entries
}

/// A path inside `root`, refusing anything that leaves it.
fn inside(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let relative = Path::new(relative);
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
    {
        return Err("paths must stay inside the folder".into());
    }
    Ok(root.join(relative))
}

/// The same for a path that must exist: symlinks may not lead out either.
fn existing(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let root = root
        .canonical()
        .map_err(|_| "the folder no longer exists".to_string())?;
    let real = inside(&root, relative)?
        .canonical()
        .map_err(|_| format!("{relative} does not exist"))?;
    if !real.starts_with(&root) {
        return Err("paths must stay inside the folder".into());
    }
    Ok(real)
}

/// Whether two paths are one file, however each is spelled.
pub fn same_file(a: &Path, b: &Path) -> bool {
    matches!((a.canonical(), b.canonical()), (Ok(a), Ok(b)) if a == b)
}

pub fn list(root: &Path, relative: &str) -> Result<Value, String> {
    let dir = existing(root, relative)?;
    let mut entries: Vec<Value> = std::fs::read_dir(&dir)
        .map_err(|error| error.to_string())?
        .flatten()
        .take(LIST_MAX)
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            if meta.file_type().is_symlink() {
                return None;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|time| time.as_millis() as u64);
            Some(json!({
                "name": entry.file_name().to_string_lossy(),
                "isFolder": meta.is_dir(),
                "size": meta.len(),
                "modifiedAt": modified,
            }))
        })
        .collect();
    entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!(entries))
}

pub fn read(root: &Path, relative: &str, base64: bool) -> Result<Value, String> {
    let file = existing(root, relative)?;
    let meta = std::fs::metadata(&file).map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Err(format!("{relative} is not a file"));
    }
    if meta.len() > READ_MAX {
        return Err(format!("{relative} is larger than 5 MB"));
    }
    let bytes = std::fs::read(&file).map_err(|error| error.to_string())?;
    if base64 {
        return Ok(json!(
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ));
    }
    String::from_utf8(bytes)
        .map(|text| json!(text))
        .map_err(|_| format!("{relative} is not text; read it with {{ encoding: \"base64\" }}"))
}

fn size_of(dir: &Path) -> u64 {
    walkdir_files(dir).iter().map(|(_, size)| size).sum()
}

/// Every regular file under `dir`, without following symlinks.
pub fn walkdir_files(dir: &Path) -> Vec<(PathBuf, u64)> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                files.push((entry.path(), entry.metadata().map(|m| m.len()).unwrap_or(0)));
            }
        }
    }
    files
}

/// Write inside `root`, a folder of the App's files `all`, which share one limit.
pub fn write(
    all: &Path,
    root: &Path,
    relative: &str,
    content: &str,
    base64: bool,
) -> Result<Value, String> {
    if relative.trim().is_empty() {
        return Err("a file name is required".into());
    }
    let bytes = decode(content, base64)?;
    std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
    if size_of(all) + bytes.len() as u64 > FILES_MAX {
        return Err("this app's files are full (500 MB)".into());
    }
    let path = place(root, relative)?;
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(json!(true))
}

fn decode(content: &str, base64: bool) -> Result<Vec<u8>, String> {
    if !base64 {
        return Ok(content.as_bytes().to_vec());
    }
    base64::engine::general_purpose::STANDARD
        .decode(content)
        .map_err(|_| "content is not valid base64".to_string())
}

/// Where a file inside `root` goes, with the folders on the way made.
fn place(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = inside(root, relative)?;
    let parent = path.parent().ok_or("a file name is required")?;
    // A link on the way must not have folders made behind it.
    let mut there = parent;
    while !there.exists() {
        there = there.parent().ok_or("a file name is required")?;
    }
    let real_root = root.canonical().map_err(|error| error.to_string())?;
    let real_there = there.canonical().map_err(|error| error.to_string())?;
    if !real_there.starts_with(&real_root) {
        return Err("paths must stay inside the folder".into());
    }
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    // The folder it lands in must still be inside, whatever links lie there.
    let real_parent = parent.canonical().map_err(|error| error.to_string())?;
    if !real_parent.starts_with(&real_root) || path.is_symlink() {
        return Err("paths must stay inside the folder".into());
    }
    Ok(path)
}

/// Write in a folder of the user's. `keep_old` puts a file it replaces in the
/// Trash. Returns what was written, in bytes.
pub fn folder_write(
    root: &Path,
    relative: &str,
    content: &str,
    base64: bool,
    keep_old: bool,
) -> Result<u64, String> {
    refuse_hidden(root, relative)?;
    if relative.trim().is_empty() {
        return Err("a file name is required".into());
    }
    let bytes = decode(content, base64)?;
    if bytes.len() as u64 > READ_MAX {
        return Err(format!("{relative} is larger than 5 MB"));
    }
    if !root.is_dir() {
        return Err("the folder no longer exists".into());
    }
    let path = place(root, relative)?;
    if path.exists() {
        if !path.is_file() {
            return Err(format!("{relative} is not a file"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path)
                .map_err(|error| error.to_string())?
                .permissions()
                .mode();
            if mode & 0o111 != 0 {
                return Err(format!("{relative} is a program; an app can't change it"));
            }
        }
        if keep_old {
            trash(&path)?;
        }
    }
    std::fs::write(&path, &bytes).map_err(|error| error.to_string())?;
    Ok(bytes.len() as u64)
}

/// Take a file out of a folder of the user's, into the Trash.
pub fn folder_remove(root: &Path, relative: &str) -> Result<Value, String> {
    refuse_hidden(root, relative)?;
    let file = existing(root, relative)?;
    if !file.is_file() {
        return Err(format!("{relative} is not a file"));
    }
    trash(&file)?;
    Ok(json!(true))
}

#[cfg(target_os = "macos")]
fn trash(file: &Path) -> Result<(), String> {
    let trash = if cfg!(test) {
        let trash = std::env::temp_dir().join("grove-test-trash");
        std::fs::create_dir_all(&trash).map_err(|error| error.to_string())?;
        trash
    } else {
        dirs::home_dir().ok_or("no Trash here")?.join(".Trash")
    };
    let name = file.file_stem().unwrap_or_default().to_string_lossy();
    let end = file
        .extension()
        .map(|end| format!(".{}", end.to_string_lossy()))
        .unwrap_or_default();
    let now = chrono::Local::now().format("%Y-%m-%d %H.%M.%S%.6f");
    std::fs::rename(file, trash.join(format!("{name} {now}{end}")))
        .map_err(|error| format!("could not move it to the Trash: {error}"))
}

#[cfg(not(target_os = "macos"))]
fn trash(file: &Path) -> Result<(), String> {
    std::fs::remove_file(file).map_err(|error| error.to_string())
}

pub fn remove(root: &Path, relative: &str) -> Result<Value, String> {
    let file = existing(root, relative)?;
    if !file.is_file() {
        return Err(format!("{relative} is not a file"));
    }
    std::fs::remove_file(file).map_err(|error| error.to_string())?;
    Ok(json!(true))
}

pub fn host_allowed(url: &str, hosts: &[String]) -> Result<url::Url, String> {
    let url = url::Url::parse(url).map_err(|_| "not a valid address".to_string())?;
    if url.scheme() != "https" {
        return Err("only https addresses can be fetched".into());
    }
    if url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return Err("the address may not name a port or a user".into());
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if !hosts.contains(&host) {
        return Err(format!("{host} is not in `access.network`"));
    }
    Ok(url)
}

/// `ctx.fetch`: one HTTPS request to an allowed host. A redirect is returned
/// as it is, so it cannot lead to a host nobody allowed.
pub async fn fetch(message: &Value, hosts: &[String]) -> Result<Value, String> {
    let url = host_allowed(message["url"].as_str().unwrap_or(""), hosts)?;
    let options = &message["options"];
    let method = options["method"]
        .as_str()
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "bad method")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(FETCH_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let mut request = client.request(method, url);
    for (name, value) in options["headers"].as_object().into_iter().flatten() {
        if !name.eq_ignore_ascii_case("host") {
            request = request.header(name, value.as_str().unwrap_or(""));
        }
    }
    match &options["body"] {
        Value::Null => {}
        Value::String(body) => request = request.body(body.clone()),
        _ => return Err("body must be a string; use JSON.stringify".into()),
    }
    let mut response = request
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let status = response.status().as_u16();
    let headers: serde_json::Map<String, Value> = response
        .headers()
        .iter()
        .filter_map(|(name, value)| Some((name.to_string(), json!(value.to_str().ok()?))))
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| error.without_url().to_string())?
    {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > READ_MAX {
            return Err("the response is larger than 5 MB".into());
        }
    }
    let body = if options["encoding"] == "base64" {
        base64::engine::general_purpose::STANDARD.encode(body)
    } else {
        String::from_utf8_lossy(&body).into_owned()
    };
    Ok(json!({ "status": status, "headers": headers, "body": body }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_stay_inside_their_folder() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("files");
        std::fs::write(temp.path().join("secret"), "x").unwrap();
        write(&root, &root, "a/b.txt", "hello", false).unwrap();
        assert_eq!(read(&root, "a/b.txt", false), Ok(json!("hello")));
        assert_eq!(list(&root, "").unwrap()[0]["name"], "a");
        for path in ["../secret", "/etc/passwd", "a/../../secret"] {
            assert!(read(&root, path, false).is_err(), "{path}");
            assert!(write(&root, &root, path, "x", false).is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path(), root.join("out")).unwrap();
            std::os::unix::fs::symlink(temp.path().join("secret"), root.join("link")).unwrap();
            for path in ["out/secret", "link"] {
                assert!(read(&root, path, false).is_err(), "{path}");
                assert!(write(&root, &root, path, "y", false).is_err(), "{path}");
            }
            assert!(write(&root, &root, "out/new", "y", false).is_err());
            assert_eq!(
                std::fs::read_to_string(temp.path().join("secret")).unwrap(),
                "x"
            );
        }
    }

    #[test]
    fn a_folder_of_the_users_is_written_with_care() {
        let temp = tempfile::Builder::new().prefix("grove").tempdir().unwrap();
        let root = temp.path().join("out");
        assert!(folder_write(&root, "a.txt", "x", false, false).is_err());
        std::fs::create_dir(&root).unwrap();
        assert_eq!(folder_write(&root, "a/b.txt", "one", false, true), Ok(3));
        assert_eq!(folder_write(&root, "a/b.txt", "four", false, true), Ok(4));
        assert_eq!(read(&root, "a/b.txt", false), Ok(json!("four")));
        for path in ["", "../x", ".git/hooks/x", "a/.env", "a"] {
            assert!(
                folder_write(&root, path, "x", false, false).is_err(),
                "{path}"
            );
        }
        let big = "x".repeat(READ_MAX as usize + 1);
        assert!(folder_write(&root, "big", &big, false, false).is_err());
        folder_remove(&root, "a/b.txt").unwrap();
        assert!(!root.join("a/b.txt").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            let program = root.join("run.sh");
            std::fs::write(&program, "x").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(folder_write(&root, "run.sh", "y", false, true).is_err());
            symlink(temp.path(), root.join("up")).unwrap();
            assert!(folder_write(&root, "up/new/x", "y", false, false).is_err());
            assert!(!temp.path().join("new").exists());
            std::fs::create_dir(root.join(".git")).unwrap();
            symlink(root.join(".git"), root.join("git")).unwrap();
            assert!(folder_write(&root, "git/config", "y", false, false).is_err());
            assert!(refuse_hidden(&root, "git").is_err());
        }
        std::fs::write(root.join(".env"), "x").unwrap();
        let seen = without_hidden(list(&root, "").unwrap());
        assert!(seen
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["name"] != ".env"));
    }

    #[test]
    fn settings_and_programs_are_not_opened_up() {
        let home = dirs::home_dir().unwrap().canonical().unwrap();
        for path in [".ssh", "Library/LaunchAgents", "x/.git", "Library"] {
            assert!(may_open_up(&home.join(path)).is_err(), "{path}");
        }
        assert!(may_open_up(Path::new("/usr/local")).is_err());
        for path in ["Movies/Films", "Library/Mobile Documents/x/Films"] {
            assert!(may_open_up(&home.join(path)).is_ok(), "{path}");
        }
    }

    #[test]
    fn broad_folders_are_refused() {
        let home = dirs::home_dir().unwrap();
        for path in [
            "/",
            "~",
            "relative",
            home.parent().unwrap().to_str().unwrap(),
        ] {
            assert!(resolve_folder(path).is_err(), "{path}");
        }
    }

    #[test]
    fn only_allowed_https_hosts_can_be_fetched() {
        let hosts = vec!["api.example.com".to_string()];
        assert!(host_allowed("https://api.example.com/x?y=1", &hosts).is_ok());
        for url in [
            "http://api.example.com/",
            "https://example.com/",
            "https://api.example.com.evil.com/",
            "https://api.example.com@evil.com/",
            "https://api.example.com:8443/",
            "https://127.0.0.1/",
            "file:///etc/passwd",
        ] {
            assert!(host_allowed(url, &hosts).is_err(), "{url}");
        }
    }
}
