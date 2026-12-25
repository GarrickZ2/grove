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
    let bytes = if base64 {
        base64::engine::general_purpose::STANDARD
            .decode(content)
            .map_err(|_| "content is not valid base64".to_string())?
    } else {
        content.as_bytes().to_vec()
    };
    std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
    if size_of(all) + bytes.len() as u64 > FILES_MAX {
        return Err("this app's files are full (500 MB)".into());
    }
    let path = inside(root, relative)?;
    let parent = path.parent().ok_or("a file name is required")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    // The folder it lands in must still be inside, whatever links lie there.
    let real_root = root.canonical().map_err(|error| error.to_string())?;
    let real_parent = parent.canonical().map_err(|error| error.to_string())?;
    if !real_parent.starts_with(&real_root) || path.is_symlink() {
        return Err("paths must stay inside the folder".into());
    }
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(json!(true))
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
