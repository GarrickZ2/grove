//! Files anywhere on the Grove host, for file links in chat.
//!
//! An agent's reply can point at any file it can reach: another repository, a
//! scratch folder, a Buddy's directory. The owner can already reach all of
//! these through a task terminal, so these routes read any path on the host.
//! They sit behind the owner's authentication only; share links never reach
//! them and keep the per-task containment in `files.rs`.

use axum::{
    body::Body,
    extract::Query,
    http::{HeaderMap, Response, StatusCode},
    Json,
};
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use super::files::{self, ApiErr, Disposition};
use crate::api::error::ApiError;
use crate::platform::CanonicalPath;
use crate::storage::{chat_history, tasks, workspace};

/// How much of each chat's history is searched for a path a reply shortened.
const HISTORY_SCAN_BYTES: u64 = 8 * 1024 * 1024;

fn error(status: StatusCode, message: impl Into<String>) -> ApiErr {
    (
        status,
        Json(ApiError {
            error: message.into(),
        }),
    )
}

#[derive(Debug, Deserialize)]
pub struct ResolveQuery {
    pub path: String,
    /// The Project and Task the link was written in; relative paths start there.
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub task: Option<String>,
}

/// The Grove task a file lives in.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct FileOwner {
    pub project_id: String,
    pub project_name: String,
    /// `repo` or `studio`.
    pub project_type: String,
    pub task_id: String,
    /// Path inside the task, `/`-separated.
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct ResolvedFile {
    /// Absolute path on the host.
    pub path: String,
    pub is_dir: bool,
    pub owner: Option<FileOwner>,
}

fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from(path));
    }
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

/// Where a task's files live on disk.
fn task_dir(project: &workspace::RegisteredProject, task: &tasks::Task) -> PathBuf {
    if project.project_type == workspace::ProjectType::Studio {
        workspace::studio_project_dir(&project.path)
            .join("tasks")
            .join(&task.id)
    } else {
        PathBuf::from(&task.worktree_path)
    }
}

/// Directories a relative path in this task's chat can mean: the task itself,
/// its Project, then the Projects it links.
fn relative_bases(project_id: &str, task_id: Option<&str>) -> Vec<PathBuf> {
    let Ok(Some(project)) = workspace::load_project_by_hash(project_id) else {
        return Vec::new();
    };
    let mut bases = Vec::new();
    if let Some(task_id) = task_id {
        if let Ok(Some(task)) = tasks::get_task(project_id, task_id) {
            bases.push(task_dir(&project, &task));
        }
    }
    bases.push(workspace::project_directory(&project));
    if let Some(task_id) = task_id {
        for linked in tasks::load_linked_project_ids(project_id, task_id).unwrap_or_default() {
            if let Ok(Some(linked)) = workspace::load_project_by_hash(&linked) {
                bases.push(workspace::project_directory(&linked));
            }
        }
    }
    bases
}

/// Read the newest part of a file, lossily as text.
fn read_tail(path: &Path, limit: u64) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len > limit {
        file.seek(SeekFrom::Start(len - limit)).ok()?;
    }
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn ends_path(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '"' | '\'' | '`' | '(' | ')' | '<' | '>' | '\\' | ',' | '='
        )
}

/// The newest absolute path in `text` that ends with `/relative` and exists.
/// An agent reads `/Users/me/other-repo/src/a.rs` with a tool, then writes
/// `src/a.rs` in its reply; the tool call still has the whole path.
fn find_suffix_in(text: &str, relative: &str) -> Option<PathBuf> {
    // Windows paths (`C:\Users\me\a.rs`, doubled when JSON-escaped)
    // are read with forward slashes, which Windows accepts too.
    let normalized;
    let (text, relative) = if cfg!(windows) {
        normalized = (
            text.replace("\\\\", "/").replace('\\', "/"),
            relative.replace('\\', "/"),
        );
        (normalized.0.as_str(), normalized.1.as_str())
    } else {
        (text, relative)
    };
    let needle = format!("/{}", relative.trim_start_matches("./"));
    for (at, _) in text.rmatch_indices(&needle) {
        let end = at + needle.len();
        if text[end..]
            .chars()
            .next()
            .is_some_and(|c| !ends_path(c) && c != ':')
        {
            continue;
        }
        let start = text[..at]
            .char_indices()
            .rev()
            .find(|&(_, c)| ends_path(c))
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        let candidate = &text[start..end];
        if !candidate.starts_with('/') && !Path::new(candidate).is_absolute() {
            continue;
        }
        let path = PathBuf::from(candidate);
        if path.exists() {
            return Some(path);
        }
    }
    None
}

/// Look for the path in the task's chats, most recently created first.
fn find_in_history(project_id: &str, task_id: &str, relative: &str) -> Option<PathBuf> {
    let mut chats = tasks::load_chat_sessions(project_id, task_id).unwrap_or_default();
    chats.sort_by_key(|chat| std::cmp::Reverse(chat.created_at));
    chats.iter().find_map(|chat| {
        let history = chat_history::history_file_path(project_id, task_id, &chat.id);
        let mut subagents: Vec<_> = chat_history::subagent_files(&history)
            .into_iter()
            .filter_map(|file| {
                let meta = std::fs::metadata(&file).ok()?;
                Some((meta.modified().ok()?, meta.len(), file))
            })
            .collect();
        subagents.sort_by_key(|(modified, ..)| std::cmp::Reverse(*modified));
        // The newest work of the Subagents, within what is read of the Chat.
        let mut budget = HISTORY_SCAN_BYTES;
        std::iter::once(history)
            .chain(subagents.into_iter().map_while(|(_, len, file)| {
                let fits = budget > 0;
                budget = budget.saturating_sub(len);
                fits.then_some(file)
            }))
            .find_map(|file| find_suffix_in(&read_tail(&file, HISTORY_SCAN_BYTES)?, relative))
    })
}

/// Agents shorten long names in replies: `~/.grove/buddies/710ade39-…/a.html`,
/// `~/.claude/projects/.../f6a0c9bf-.../a.txt`. A segment holding `…` or `...`
/// stands for one entry whose name starts and ends the same way; the path is
/// used only when exactly one file fits.
fn expand_elided(path: &Path) -> Option<PathBuf> {
    let parts: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().replace("...", "…"))
        .collect();
    let mut found = Vec::new();
    let mut budget = 5_000usize;
    walk_elided(PathBuf::new(), &parts, &mut found, &mut budget);
    (found.len() == 1).then(|| found.remove(0))
}

fn walk_elided(at: PathBuf, rest: &[String], found: &mut Vec<PathBuf>, budget: &mut usize) {
    if found.len() > 1 || *budget == 0 {
        return;
    }
    let Some((part, rest)) = rest.split_first() else {
        if at.exists() {
            found.push(at);
        }
        return;
    };
    let Some((head, tail)) = part.split_once('…') else {
        walk_elided(at.join(part), rest, found, budget);
        return;
    };
    let Ok(entries) = std::fs::read_dir(&at) else {
        return;
    };
    for entry in entries.flatten() {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.len() >= head.len() + tail.len() && name.starts_with(head) && name.ends_with(tail) {
            walk_elided(at.join(&name), rest, found, budget);
        }
    }
}

fn existing(path: PathBuf) -> Option<PathBuf> {
    if path.exists() {
        return Some(path);
    }
    let text = path.to_string_lossy();
    if text.contains('…') || text.contains("...") {
        return expand_elided(&path);
    }
    None
}

fn locate(query: &ResolveQuery) -> Option<PathBuf> {
    let requested = query.path.trim();
    if requested.is_empty() {
        return None;
    }
    let path = expand_home(requested);
    if path.is_absolute() {
        return existing(path);
    }
    let project = query.project.as_deref()?;
    let task = query.task.as_deref();
    relative_bases(project, task)
        .into_iter()
        .find_map(|base| existing(base.join(&path)))
        .or_else(|| find_in_history(project, task?, requested))
}

fn relative_slash_path(path: &Path, root: &Path) -> Option<String> {
    let rest = path.strip_prefix(root).ok()?;
    Some(
        rest.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// The Grove task whose directory holds `path`, the deepest one if several do.
/// `preferred` (the Project the link was written in) wins a tie.
fn find_owner(path: &Path, preferred: Option<&str>) -> Option<FileOwner> {
    let mut best: Option<(usize, bool, FileOwner)> = None;
    for (project_id, project) in workspace::load_projects_with_ids().unwrap_or_default() {
        let project_type = match project.project_type {
            workspace::ProjectType::Repo => "repo",
            workspace::ProjectType::Studio => "studio",
            workspace::ProjectType::Buddy => continue,
        };
        for task in tasks::load_tasks(&project_id).unwrap_or_default() {
            let Ok(root) = task_dir(&project, &task).canonical() else {
                continue;
            };
            let Some(relative) = relative_slash_path(path, &root) else {
                continue;
            };
            let depth = root.components().count();
            let is_preferred = preferred == Some(project_id.as_str());
            let better = match &best {
                None => true,
                Some((best_depth, best_preferred, _)) => {
                    depth > *best_depth || (depth == *best_depth && is_preferred && !best_preferred)
                }
            };
            if better {
                best = Some((
                    depth,
                    is_preferred,
                    FileOwner {
                        project_id: project_id.clone(),
                        project_name: project.name.clone(),
                        project_type: project_type.to_string(),
                        task_id: task.id.clone(),
                        path: relative,
                    },
                ));
            }
        }
    }
    best.map(|(_, _, owner)| owner)
}

/// GET /api/v1/host-files/resolve?path=&project=&task=
pub async fn resolve(Query(query): Query<ResolveQuery>) -> Result<Json<ResolvedFile>, ApiErr> {
    let result = tokio::task::spawn_blocking(move || {
        let path = locate(&query)?.canonical().ok()?;
        let owner = find_owner(&path, query.project.as_deref());
        Some(ResolvedFile {
            path: path.to_string_lossy().into_owned(),
            is_dir: path.is_dir(),
            owner,
        })
    })
    .await
    .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    result
        .map(Json)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "File not found"))
}

#[derive(Debug, Deserialize)]
pub struct HostPathQuery {
    pub path: String,
    #[serde(default)]
    pub disposition: Disposition,
    /// `reveal` shows the file in the file manager instead of opening it.
    #[serde(default)]
    pub action: Option<String>,
}

fn existing_file(path: &str) -> Result<PathBuf, ApiErr> {
    let path = expand_home(path.trim());
    if !path.is_absolute() {
        return Err(error(StatusCode::BAD_REQUEST, "Path must be absolute"));
    }
    let canonical = path
        .canonical()
        .map_err(|_| error(StatusCode::NOT_FOUND, "File not found"))?;
    Ok(canonical)
}

/// GET /api/v1/host-files/raw?path=/abs/file
pub async fn raw(
    Query(query): Query<HostPathQuery>,
    headers: HeaderMap,
) -> Result<Response<Body>, ApiErr> {
    let canonical = existing_file(&query.path)?;
    if !canonical.is_file() {
        return Err(error(StatusCode::BAD_REQUEST, "Path is not a file"));
    }
    files::serve_canonical(&canonical, &query.disposition, headers).await
}

/// POST /api/v1/host-files/open?path=/abs/file[&action=reveal]
pub async fn open(Query(query): Query<HostPathQuery>) -> Result<StatusCode, ApiErr> {
    let canonical = existing_file(&query.path)?;
    if query.action.as_deref() == Some("reveal") {
        super::studio_common::reveal_in_file_manager(&canonical).map_err(|e| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to reveal path: {e}"),
            )
        })?;
    } else {
        super::studio_common::open_with_default_app(&canonical);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_newest_existing_full_path_for_a_suffix() {
        let temp = tempfile::tempdir().unwrap();
        let old = temp.path().join("old/src/a.rs");
        let new = temp.path().join("new/src/a.rs");
        for path in [&old, &new] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        let text = format!(
            r#"{{"path":"{}"}} {{"path":"{}"}} {{"path":"/gone/src/a.rs"}}"#,
            old.display(),
            new.display()
        );
        assert_eq!(find_suffix_in(&text, "src/a.rs"), Some(new));
    }

    #[test]
    fn suffix_must_end_at_a_path_boundary() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("src/a.rs.bak");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "").unwrap();
        let text = format!(r#""{}""#, file.display());
        assert_eq!(find_suffix_in(&text, "src/a.rs"), None);
        assert_eq!(find_suffix_in(&text, "src/a.rs.bak"), Some(file));
    }

    #[test]
    fn suffix_may_carry_a_line_number() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("src/a.rs");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "").unwrap();
        let text = format!("see {}:42 here", file.display());
        assert_eq!(find_suffix_in(&text, "src/a.rs"), Some(file));
    }

    #[test]
    fn an_elided_segment_matches_its_only_entry() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("710ade39-1111-2222/a.html");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "").unwrap();
        let elided = temp.path().join("710ade39-…/a.html");
        assert_eq!(existing(elided.clone()), Some(file.clone()));
        // A sibling without the file does not make it ambiguous; one with it does.
        std::fs::create_dir_all(temp.path().join("710ade39-3333")).unwrap();
        assert_eq!(existing(elided.clone()), Some(file));
        std::fs::write(temp.path().join("710ade39-3333/a.html"), "").unwrap();
        assert_eq!(existing(elided), None, "ambiguous");
    }

    #[test]
    fn a_whole_elided_segment_stands_for_one_folder() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("projects/-Users-me/f6a0c9bf-77/out.txt");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::create_dir_all(temp.path().join("projects/-Users-other/x")).unwrap();
        std::fs::write(&file, "").unwrap();
        let elided = temp.path().join("projects/.../f6a0c9bf-.../out.txt");
        assert_eq!(existing(elided), Some(file));
    }

    #[test]
    fn relative_path_uses_forward_slashes() {
        let root = Path::new("/a/b");
        assert_eq!(
            relative_slash_path(Path::new("/a/b/c/d.md"), root).as_deref(),
            Some("c/d.md")
        );
        assert_eq!(relative_slash_path(Path::new("/a/x.md"), root), None);
    }
}
