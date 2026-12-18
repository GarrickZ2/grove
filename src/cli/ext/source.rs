//! `grove ext source …` — the git repos and folders Extensions come from.

use clap::Subcommand;
use serde_json::{json, Value};

use super::{absolute, enc, s, table, Ctx, Res};

#[derive(Subcommand, Debug, Clone)]
pub enum SourceCommand {
    /// List Sources with how many Skills, MCP servers and Plugins each holds
    #[command(visible_alias = "list")]
    Ls {
        /// Also ask each git Source's remote whether it has new commits
        #[arg(long)]
        check: bool,
    },
    /// Add a git repo or local folder, and scan it right away
    #[command(after_help = "\
Examples:
  grove ext source add https://github.com/anthropics/skills
  grove ext source add git@github.com:me/tools.git --subpath skills --name my-tools
  grove ext source add ~/work/my-skills")]
    Add {
        /// Git URL (https://…, git@…) or a local folder
        location: String,
        /// Name shown in Grove (default: the repo or folder name)
        #[arg(long)]
        name: Option<String>,
        /// Only scan this folder inside the repo
        #[arg(long)]
        subpath: Option<String>,
    },
    /// Pull git Sources and rescan folders for new or changed Extensions
    Sync {
        /// One Source (default: all of them)
        name: Option<String>,
    },
    /// Rename a Source; installed Extensions keep working
    Rename { name: String, new_name: String },
    /// Remove a Source and uninstall everything installed from it
    #[command(visible_alias = "remove")]
    Rm { name: String },
}

pub async fn run(ctx: &Ctx, command: SourceCommand) -> Res {
    match command {
        SourceCommand::Ls { check } => {
            let sources = if check {
                ctx.post("/skills/sources/check-updates", json!({})).await?
            } else {
                ctx.get("/skills/sources").await?
            };
            if !ctx.json_out(&sources) {
                print_sources(&sources, check);
            }
            Ok(())
        }
        SourceCommand::Add {
            location,
            name,
            subpath,
        } => {
            let git = is_git(&location);
            let url = if git {
                location.clone()
            } else {
                absolute(&location)?
            };
            let name = name.unwrap_or_else(|| default_name(&url));
            let created = ctx
                .post(
                    "/skills/sources",
                    json!({
                        "name": name,
                        "source_type": if git { "git" } else { "local" },
                        "url": url,
                        "subpath": subpath,
                    }),
                )
                .await?;
            ctx.done(
                &created,
                format!(
                    "Added source '{}': {} skills, {} MCP servers, {} plugins",
                    s(&created, "name"),
                    s(&created, "skill_count"),
                    s(&created, "mcp_count"),
                    s(&created, "plugin_count"),
                ),
            );
            Ok(())
        }
        SourceCommand::Sync { name } => {
            let synced = match &name {
                Some(name) => {
                    ctx.post(&format!("/skills/sources/{}/sync", enc(name)), json!({}))
                        .await?
                }
                None => ctx.post("/skills/sources/sync-all", json!({})).await?,
            };
            if !ctx.json_out(&synced) {
                print_sources(&Value::Array(as_list(synced)), false);
            }
            Ok(())
        }
        SourceCommand::Rename { name, new_name } => {
            let renamed = ctx
                .post(
                    &format!("/skills/sources/{}/rename", enc(&name)),
                    json!({ "new_name": new_name }),
                )
                .await?;
            ctx.done(&renamed, format!("Renamed source '{name}' to '{new_name}'"));
            Ok(())
        }
        SourceCommand::Rm { name } => {
            let removed = ctx
                .delete(&format!("/skills/sources/{}", enc(&name)))
                .await?;
            ctx.done(&removed, format!("Removed source '{name}'"));
            Ok(())
        }
    }
}

fn as_list(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        Value::Null => Vec::new(),
        other => vec![other],
    }
}

fn print_sources(sources: &Value, check: bool) {
    let rows = sources
        .as_array()
        .into_iter()
        .flatten()
        .map(|source| {
            let mut synced = s(source, "last_synced");
            synced.truncate(16);
            let mut row = vec![
                s(source, "name"),
                s(source, "source_type"),
                s(source, "skill_count"),
                s(source, "mcp_count"),
                s(source, "plugin_count"),
                synced.replace('T', " "),
            ];
            if check {
                let updates = source["has_remote_updates"].as_bool() == Some(true);
                row.push(if updates { "yes" } else { "" }.into());
            }
            let mut location = s(source, "url");
            if let Some(subpath) = source["subpath"].as_str().filter(|p| !p.is_empty()) {
                location = format!("{location} ({subpath})");
            }
            row.push(location);
            row
        })
        .collect();
    let mut headers = vec!["NAME", "TYPE", "SKILLS", "MCP", "PLUGINS", "SYNCED"];
    if check {
        headers.push("UPDATES");
    }
    headers.push("LOCATION");
    table(&headers, rows);
}

fn is_git(location: &str) -> bool {
    location.contains("://") || location.starts_with("git@") || location.ends_with(".git")
}

/// `https://github.com/a/skills.git` → `skills`; `~/x/my-skills/` → `my-skills`.
fn default_name(url: &str) -> String {
    let tail = url
        .trim_end_matches('/')
        .rsplit(['/', ':', '\\'])
        .next()
        .unwrap_or(url);
    let tail = tail.strip_suffix(".git").unwrap_or(tail);
    if tail.is_empty() {
        "source".into()
    } else {
        tail.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_git_from_folders_and_names_them() {
        assert!(is_git("https://github.com/a/b"));
        assert!(is_git("git@github.com:a/b.git"));
        assert!(!is_git("~/work/skills"));
        assert_eq!(default_name("https://github.com/a/skills.git"), "skills");
        assert_eq!(default_name("git@github.com:a/tools.git"), "tools");
        assert_eq!(default_name("/Users/me/my-skills/"), "my-skills");
    }
}
