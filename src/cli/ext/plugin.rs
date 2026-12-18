//! `grove ext plugin …` — install, review, update and run Grove plugins, and
//! the developer loop for your own: new, link, sdk update, restart.

use std::path::{Path, PathBuf};

use clap::Subcommand;
use serde_json::{json, Value};

use super::{absolute, confirm, enc, require_person, s, table, Ctx, Res};

pub(super) const PLUGIN_HELP: &str = "\
A plugin is a folder with a plugin.json. Installed plugins (from a folder, a
.zip or git) are copies under ~/.grove/plugins; dev plugins run from your own
folder. A new or changed plugin does nothing until the user approves what it
may do: `approve` and `update --apply` ask the user at a terminal, and never
work from inside a Grove Task.

Without <PLUGIN>, commands use the plugin whose folder holds the current
directory. <PLUGIN> is an id (pl-…) or a name.

Develop a plugin:
  grove ext plugin new my-panel            # scaffold ./my-panel and register it as a dev plugin
  cd my-panel && npm install && npm run dev
  grove ext plugin restart                 # pick up a rebuilt backend / MCP server
  grove ext plugin sdk update              # refresh src/grove-sdk/ after upgrading Grove
  grove ext plugin approve                 # let it take effect (asks you to confirm)
Guide: docs/plugin-development.md, or AGENTS.md in the scaffolded folder.";

#[derive(Subcommand, Debug, Clone)]
pub enum PluginCommand {
    /// List plugins with their source, approval state and whether they run
    #[command(visible_alias = "list")]
    Ls,
    /// Print a plugin's details: permissions to approve, what it contributes,
    /// build and SDK state, pending update
    Show { plugin: Option<String> },
    /// Scaffold a new plugin in <DIR>/<NAME> and register it as a dev plugin
    New {
        /// Plugin name; also the folder name
        name: String,
        /// Folder to create it in (default: the current directory)
        #[arg(long, value_name = "DIR")]
        dir: Option<String>,
    },
    /// Register an existing plugin folder as a dev plugin, run from where it is
    Link {
        /// Folder with a plugin.json (default: the current directory)
        path: Option<String>,
    },
    /// Install a plugin from a folder, a .zip or a git repo (as a copy).
    /// Installing one that is already installed stages an update instead
    #[command(after_help = "\
Examples:
  grove ext plugin install ./dist-plugin
  grove ext plugin install my-plugin-0.2.0.zip
  grove ext plugin install https://github.com/me/grove-plugins --subpath todo")]
    Install {
        /// Folder, .zip file, or git URL
        location: String,
        /// With a git URL: the folder inside the repo that holds plugin.json
        #[arg(long)]
        subpath: Option<String>,
    },
    /// Uninstall a plugin and delete its data. A dev plugin's own folder is
    /// left alone
    #[command(visible_alias = "rm")]
    Uninstall { plugin: Option<String> },
    /// Review what a plugin may do and let it take effect (asks the user)
    Approve { plugin: Option<String> },
    /// Stop a plugin and withdraw its approval, without uninstalling it
    Revoke { plugin: Option<String> },
    /// Fetch a git plugin's latest version and show what changes; --apply to
    /// switch to it (asks the user), --discard to drop it
    #[command(after_help = "\
A folder or .zip plugin is updated by installing the new folder or .zip
again (`grove ext plugin install …`), which stages it here for review.")]
    Update {
        plugin: Option<String>,
        /// Switch to the staged version after the user approves it
        #[arg(long, conflicts_with = "discard")]
        apply: bool,
        /// Drop the staged version
        #[arg(long)]
        discard: bool,
    },
    /// Start a plugin's backend
    Start { plugin: Option<String> },
    /// Stop a plugin's backend
    Stop { plugin: Option<String> },
    /// Restart a plugin's backend, e.g. after rebuilding it
    Restart { plugin: Option<String> },
    /// Show whether a plugin's backend runs, and its recent log
    Status {
        plugin: Option<String>,
        /// How many log lines to print
        #[arg(long, default_value_t = 20)]
        lines: usize,
    },
    /// The vendored Grove SDK in a dev plugin's src/grove-sdk/
    Sdk {
        #[command(subcommand)]
        command: SdkCommand,
    },
}

#[derive(Subcommand, Debug, Clone)]
pub enum SdkCommand {
    /// Rewrite src/grove-sdk/ (and docs/) with the SDK of this Grove. Touches
    /// nothing else; run `npm run build` afterwards
    Update { plugin: Option<String> },
}

pub async fn run(ctx: &Ctx, command: PluginCommand) -> Res {
    match command {
        PluginCommand::Ls => {
            let plugins = all(ctx).await?;
            if ctx.json_out(&Value::Array(plugins.clone())) {
                return Ok(());
            }
            let rows = plugins
                .iter()
                .map(|p| {
                    vec![
                        s(p, "id"),
                        s(p, "name"),
                        s(p, "version"),
                        s(p, "source"),
                        state(p),
                        s(&p["lifecycle"], "state"),
                    ]
                })
                .collect();
            table(
                &["ID", "NAME", "VERSION", "SOURCE", "STATE", "BACKEND"],
                rows,
            );
            Ok(())
        }
        PluginCommand::Show { plugin } => {
            let p = find(ctx, plugin.as_deref()).await?;
            if ctx.json_out(&p) {
                return Ok(());
            }
            println!("{} {} ({})", s(&p, "name"), s(&p, "version"), s(&p, "id"));
            println!("Source: {}  {}", s(&p, "source"), s(&p, "local_path"));
            if let Some(url) = p["git_url"].as_str() {
                println!("Git: {url}");
            }
            println!("State: {}", state(&p));
            let parts: Vec<&String> = p["contributes"]
                .as_object()
                .map(|o| {
                    o.iter()
                        .filter(|(_, v)| !v.is_null())
                        .map(|(k, _)| k)
                        .collect()
                })
                .unwrap_or_default();
            if !parts.is_empty() {
                println!(
                    "Contributes: {}",
                    parts
                        .iter()
                        .map(|k| k.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                );
            }
            if let Some(sdk) = p["sdk_status"].as_str() {
                println!("SDK: {sdk}");
            }
            println!();
            print_review(&p["review"]);
            if let Some(update) = p.get("pending_update").filter(|u| !u.is_null()) {
                println!();
                print_update(update);
            }
            Ok(())
        }
        PluginCommand::New { name, dir } => {
            let parent = absolute(dir.as_deref().unwrap_or("."))?;
            let created = ctx
                .post("/plugins/scaffold", json!({ "path": parent, "name": name }))
                .await?;
            ctx.done(
                &created,
                format!(
                    "Created dev plugin '{}' ({}) in {}\nNext: {}\nThen approve it: grove ext plugin approve {}",
                    s(&created, "name"),
                    s(&created, "id"),
                    s(&created, "path"),
                    s(&created, "next"),
                    s(&created, "id"),
                ),
            );
            Ok(())
        }
        PluginCommand::Link { path } => {
            let dir = absolute(path.as_deref().unwrap_or("."))?;
            if !Path::new(&dir).join("plugin.json").is_file() && !ctx.conn.remote {
                return Err(format!("{dir} has no plugin.json"));
            }
            let linked = ctx.post("/plugins", json!({ "path": dir })).await?;
            let plugin = &linked["plugin"];
            ctx.done(
                &linked,
                format!(
                    "Linked dev plugin '{}' ({}) from {dir}\nApprove it to take effect: grove ext plugin approve {}",
                    s(plugin, "name"),
                    s(plugin, "id"),
                    s(plugin, "id"),
                ),
            );
            Ok(())
        }
        PluginCommand::Install { location, subpath } => {
            let installed = install(ctx, &location, subpath).await?;
            let plugin = &installed["plugin"];
            let id = s(plugin, "id");
            // An already installed plugin gets the new version staged.
            let fresh = find(ctx, Some(&id)).await?;
            let message = if fresh.get("pending_update").is_some_and(|u| !u.is_null()) {
                format!(
                    "'{}' is already installed; the new version is staged.\nReview: grove ext plugin update {id}   Switch: grove ext plugin update {id} --apply",
                    s(plugin, "name")
                )
            } else {
                format!(
                    "Installed plugin '{}' ({id}). It does nothing until approved:\n  grove ext plugin approve {id}",
                    s(plugin, "name")
                )
            };
            ctx.done(&installed, message);
            Ok(())
        }
        PluginCommand::Uninstall { plugin } => {
            let p = find(ctx, plugin.as_deref()).await?;
            let removed = ctx
                .delete(&format!("/plugins/{}", enc(&s(&p, "id"))))
                .await?;
            ctx.done(&removed, format!("Uninstalled plugin '{}'", s(&p, "name")));
            Ok(())
        }
        PluginCommand::Approve { plugin } => {
            require_person("Approving a plugin")?;
            let p = find(ctx, plugin.as_deref()).await?;
            if p["review"].is_null() {
                return Err("its plugin.json is missing or invalid".into());
            }
            println!("{} {} ({})\n", s(&p, "name"), s(&p, "version"), s(&p, "id"));
            print_review(&p["review"]);
            println!();
            if !confirm("Let this plugin take effect with the access above?") {
                return Err("not approved".into());
            }
            let digest = s(&p["review"], "digest");
            let approved = ctx
                .post(
                    &format!("/plugins/{}/approve", enc(&s(&p, "id"))),
                    json!({ "digest": digest }),
                )
                .await?;
            ctx.done(&approved, format!("Approved plugin '{}'", s(&p, "name")));
            Ok(())
        }
        PluginCommand::Revoke { plugin } => {
            let p = find(ctx, plugin.as_deref()).await?;
            let revoked = ctx
                .post(&format!("/plugins/{}/revoke", enc(&s(&p, "id"))), json!({}))
                .await?;
            ctx.done(
                &revoked,
                format!("Revoked plugin '{}'; it stays installed", s(&p, "name")),
            );
            Ok(())
        }
        PluginCommand::Update {
            plugin,
            apply,
            discard,
        } => update(ctx, plugin.as_deref(), apply, discard).await,
        PluginCommand::Start { plugin } => control(ctx, plugin.as_deref(), "start").await,
        PluginCommand::Stop { plugin } => control(ctx, plugin.as_deref(), "stop").await,
        PluginCommand::Restart { plugin } => control(ctx, plugin.as_deref(), "restart").await,
        PluginCommand::Status { plugin, lines } => {
            let p = find(ctx, plugin.as_deref()).await?;
            let runtime = ctx
                .get(&format!("/plugins/{}/runtime", enc(&s(&p, "id"))))
                .await?;
            if ctx.json_out(&runtime) {
                return Ok(());
            }
            print_runtime(&s(&p, "name"), &runtime, lines);
            Ok(())
        }
        PluginCommand::Sdk {
            command: SdkCommand::Update { plugin },
        } => {
            let p = find(ctx, plugin.as_deref()).await?;
            if s(&p, "source") != "dev" {
                return Err(format!(
                    "'{}' is an installed copy; its SDK belongs to its source folder. \
                     Link that folder with `grove ext plugin link <folder>` and update it there",
                    s(&p, "name")
                ));
            }
            let updated = ctx
                .post(
                    &format!("/plugins/{}/update-sdk", enc(&s(&p, "id"))),
                    json!({}),
                )
                .await?;
            if ctx.json_out(&updated) {
                return Ok(());
            }
            println!("Updated the Grove SDK in {}:", s(&p, "local_path"));
            for file in updated["files"].as_array().into_iter().flatten() {
                println!("  {}", file.as_str().unwrap_or_default());
            }
            for file in updated["removedLegacy"].as_array().into_iter().flatten() {
                println!("  removed {}", file.as_str().unwrap_or_default());
            }
            println!("Rebuild with `npm run build`.");
            Ok(())
        }
    }
}

async fn install(ctx: &Ctx, location: &str, subpath: Option<String>) -> Res<Value> {
    let local = Path::new(&crate::storage::workspace::expand_tilde(location)).to_path_buf();
    let is_url = location.contains("://") || location.starts_with("git@");
    if !is_url
        && local
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
    {
        let bytes = std::fs::read(&local).map_err(|e| format!("{}: {e}", local.display()))?;
        let name = local
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "plugin.zip".into());
        return ctx
            .conn
            .upload("/api/v1/plugins/install-zip", &name, bytes)
            .await
            .map_err(|e| e.to_string());
    }
    if is_url {
        return ctx
            .post(
                "/plugins/install-git",
                json!({ "url": location, "subpath": subpath }),
            )
            .await;
    }
    let path = absolute(location)?;
    ctx.post("/plugins/install-local", json!({ "path": path }))
        .await
}

async fn update(ctx: &Ctx, plugin: Option<&str>, apply: bool, discard: bool) -> Res {
    let mut p = find(ctx, plugin).await?;
    let id = s(&p, "id");
    let name = s(&p, "name");
    if discard {
        let dropped = ctx.delete(&format!("/plugins/{}/update", enc(&id))).await?;
        ctx.done(&dropped, format!("Dropped the staged update of '{name}'"));
        return Ok(());
    }
    let staged = |p: &Value| p.get("pending_update").is_some_and(|u| !u.is_null());
    if !staged(&p) && !apply {
        match s(&p, "source").as_str() {
            "git" => {
                let url = s(&p, "git_url");
                ctx.post(
                    "/plugins/install-git",
                    json!({ "url": url, "subpath": p["subpath"] }),
                )
                .await?;
                p = find(ctx, Some(&id)).await?;
            }
            "dev" => {
                return Err(format!(
                    "'{name}' is a dev plugin and runs from its folder; rebuild it and \
                     `grove ext plugin restart {id}`"
                ))
            }
            _ => {
                return Err(format!(
                    "'{name}' was installed from a folder or .zip; install the new one with \
                     `grove ext plugin install <folder|zip>` to stage it"
                ))
            }
        }
    }
    let Some(update) = p.get("pending_update").filter(|u| !u.is_null()).cloned() else {
        if apply {
            return Err(format!("'{name}' has no staged update"));
        }
        ctx.done(&p, format!("'{name}' is up to date"));
        return Ok(());
    };
    if !apply {
        if !ctx.json_out(&update) {
            print_update(&update);
            println!("\nSwitch to it: grove ext plugin update {id} --apply");
        }
        return Ok(());
    }
    require_person("Applying a plugin update")?;
    print_update(&update);
    println!();
    if !confirm(&format!(
        "Update '{name}' to {} with the access above?",
        s(&update, "to")
    )) {
        return Err("not applied".into());
    }
    let applied = ctx
        .post(
            &format!("/plugins/{}/update/apply", enc(&id)),
            json!({ "digest": s(&update, "digest") }),
        )
        .await?;
    ctx.done(
        &applied,
        format!("Updated '{name}' to {}", s(&update, "to")),
    );
    Ok(())
}

async fn control(ctx: &Ctx, plugin: Option<&str>, action: &str) -> Res {
    let p = find(ctx, plugin).await?;
    let runtime = ctx
        .post(
            &format!("/plugins/{}/runtime/{action}", enc(&s(&p, "id"))),
            json!({}),
        )
        .await?;
    if !ctx.json_out(&runtime) {
        print_runtime(&s(&p, "name"), &runtime, 0);
    }
    Ok(())
}

async fn all(ctx: &Ctx) -> Res<Vec<Value>> {
    let listed = ctx.get("/plugins").await?;
    Ok(listed["plugins"].as_array().cloned().unwrap_or_default())
}

/// The plugin named by id or name, or else the one whose folder holds the
/// current directory.
async fn find(ctx: &Ctx, wanted: Option<&str>) -> Res<Value> {
    let plugins = all(ctx).await?;
    if let Some(wanted) = wanted {
        if let Some(p) = plugins.iter().find(|p| s(p, "id") == wanted) {
            return Ok(p.clone());
        }
        let named: Vec<&Value> = plugins
            .iter()
            .filter(|p| s(p, "name").eq_ignore_ascii_case(wanted))
            .collect();
        return match named.as_slice() {
            [one] => Ok((*one).clone()),
            [] => Err(format!("no plugin '{wanted}' (see `grove ext plugin ls`)")),
            many => Err(format!(
                "'{wanted}' names {} plugins; use an id: {}",
                many.len(),
                many.iter()
                    .map(|p| s(p, "id"))
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        };
    }
    let Some(root) = plugin_root(&std::env::current_dir().map_err(|e| e.to_string())?) else {
        return Err(
            "name a plugin, or run this inside a plugin folder (one with plugin.json)".into(),
        );
    };
    plugins
        .iter()
        .find(|p| same_dir(Path::new(&s(p, "local_path")), &root))
        .cloned()
        .ok_or_else(|| {
            format!(
                "{} is not registered; `grove ext plugin link` registers it as a dev plugin",
                root.display()
            )
        })
}

/// The nearest folder at or above `dir` with a plugin.json.
fn plugin_root(dir: &Path) -> Option<PathBuf> {
    dir.ancestors()
        .find(|d| d.join("plugin.json").is_file())
        .map(Path::to_path_buf)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| dunce::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    canon(a) == canon(b)
}

fn state(p: &Value) -> String {
    let mut state = match s(p, "status").as_str() {
        "pending" => "needs approval".to_string(),
        "changed" => "changed, needs approval".to_string(),
        other => other.to_string(),
    };
    if p["exists"].as_bool() == Some(false) {
        state = "folder missing".into();
    } else if p["built"].as_bool() == Some(false) {
        state.push_str(", not built");
    }
    if p.get("pending_update").is_some_and(|u| !u.is_null()) {
        state.push_str(", update staged");
    }
    if s(p, "sdk_status") == "outdated" {
        state.push_str(", SDK outdated");
    }
    state
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect()
}

/// What approving a plugin lets it do.
fn print_review(review: &Value) {
    if review.is_null() {
        println!("(plugin.json is missing or invalid)");
        return;
    }
    if review["full_trust"].as_bool() == Some(true) {
        println!("⚠ Full trust: it runs programs with your user's full access to this machine.");
    }
    let permissions = strings(&review["permissions"]);
    println!(
        "Permissions: {}",
        if permissions.is_empty() {
            "none".into()
        } else {
            permissions.join(", ")
        }
    );
    for process in review["processes"].as_array().into_iter().flatten() {
        let args = strings(&process["args"]).join(" ");
        println!(
            "Runs ({}): {} {args}{}",
            s(process, "kind"),
            s(process, "command"),
            if process["sandboxed"].as_bool() == Some(true) {
                "  [sandboxed]"
            } else {
                "  [not sandboxed]"
            }
        );
    }
    if review["network"].as_bool() == Some(true) {
        println!("Network: yes");
    }
    let agent: Vec<&str> = review["agent"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, on)| on.as_bool() == Some(true))
        .map(|(key, _)| key.as_str())
        .collect();
    if !agent.is_empty() {
        println!("Reaches agents through: {}", agent.join(", "));
    }
    let data = strings(&review["data"]);
    if !data.is_empty() {
        println!("Reads/writes: {}", data.join(", "));
    }
}

fn print_update(update: &Value) {
    println!("Staged update: {} → {}", s(update, "from"), s(update, "to"));
    let changes = &update["changes"];
    for (key, label) in [
        ("permissions_added", "Permissions added"),
        ("permissions_removed", "Permissions removed"),
        ("contributions_added", "Adds"),
        ("contributions_removed", "Removes"),
        ("contributions_changed", "Changes"),
    ] {
        let items = strings(&changes[key]);
        if !items.is_empty() {
            println!("{label}: {}", items.join(", "));
        }
    }
    let files: Vec<String> = ["added", "changed", "removed"]
        .iter()
        .filter_map(|k| changes["files"][*k].as_u64().map(|n| (k, n)))
        .filter(|(_, n)| *n > 0)
        .map(|(k, n)| format!("{n} {k}"))
        .collect();
    if !files.is_empty() {
        println!("Files: {}", files.join(", "));
    }
    println!("\nAccess after the update:");
    print_review(&update["review"]);
}

fn print_runtime(name: &str, runtime: &Value, lines: usize) {
    let mut line = format!("{name}: {}", s(runtime, "state"));
    if let Some(pid) = runtime["pid"].as_u64() {
        line.push_str(&format!(" (pid {pid})"));
    }
    if let Some(detail) = runtime["detail"].as_str() {
        line.push_str(&format!(" — {detail}"));
    }
    println!("{line}");
    if let Some(error) = runtime["last_error"].as_str() {
        println!("Last error: {error}");
    }
    let logs = strings(&runtime["logs"]);
    if lines > 0 && !logs.is_empty() {
        println!();
        for log in &logs[logs.len().saturating_sub(lines)..] {
            println!("{log}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_plugin_folder_above_the_current_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("my-plugin");
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::write(root.join("plugin.json"), "{}").unwrap();
        let found = plugin_root(&root.join("src/deep")).unwrap();
        assert!(same_dir(&found, &root));
        assert!(plugin_root(temp.path()).is_none());
    }

    #[test]
    fn describes_state_for_people() {
        let p =
            json!({"status": "pending", "exists": true, "built": false, "sdk_status": "outdated"});
        assert_eq!(state(&p), "needs approval, not built, SDK outdated");
    }
}
