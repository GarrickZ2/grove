//! `grove ext mcp …` — MCP servers, described the way the official MCP
//! Registry does (a server.json with `packages` or `remotes`), and given to
//! agents globally, for one project, or for one Buddy.

use clap::{Args, Subcommand};
use serde_json::{json, Map, Value};

use super::{absolute, enc, explore, pick, s, short, table, Ctx, Res};

const SERVER_SCHEMA: &str =
    "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";

// Parsed once per run; boxing the big variant buys nothing.
#[allow(clippy::large_enum_variant)]
#[derive(Subcommand, Debug, Clone)]
pub enum McpCommand {
    /// List MCP servers from every Source, with the agents that have each
    #[command(visible_alias = "list")]
    Ls {
        /// Only installed ones, one row per agent and scope
        #[arg(long)]
        installed: bool,
    },
    /// Print an MCP server's server.json and where it is installed
    Show {
        /// Name, or <source>/<name>
        mcp: String,
    },
    /// Define a new MCP server and give it to agents
    #[command(after_help = "\
Give exactly one of --url, --npm, --pypi or --oci. A server that needs keys
declares them with --env (package) or --header (remote) and gets their
values with --set; values marked secret are never printed.

Examples:
  grove ext mcp add context7 --npm @upstash/context7-mcp
  grove ext mcp add github --url https://api.githubcopilot.com/mcp/ \\
      --header Authorization --secret --set 'Authorization=Bearer ghp_…'
  grove ext mcp add fetch --pypi mcp-server-fetch --agent claude-acp
  grove ext mcp add db --npm @me/db-mcp --env DB_URL --set DB_URL=postgres://… --project .

A remote server that signs in with OAuth: add it, then `grove ext mcp login <name>`.")]
    Add {
        /// Name shown in Grove and to agents
        name: String,
        #[command(flatten)]
        runtime: RuntimeArgs,
        /// Package version (default: latest)
        #[arg(long = "pkg-version", value_name = "VERSION")]
        version: Option<String>,
        /// Argument passed to the package; repeat for several
        #[arg(long = "arg", value_name = "ARG", allow_hyphen_values = true)]
        args: Vec<String>,
        /// Environment variable the package needs; repeat for several
        #[arg(long = "env", value_name = "NAME")]
        env: Vec<String>,
        /// HTTP header the remote server needs; repeat for several
        #[arg(long = "header", value_name = "NAME")]
        headers: Vec<String>,
        /// Mark every --env / --header as secret
        #[arg(long)]
        secret: bool,
        /// One line on what it does
        #[arg(long)]
        description: Option<String>,
        #[command(flatten)]
        install: InstallArgs,
    },
    /// Give an MCP server (one you added, or from a Source) to agents
    #[command(after_help = "\
Installing again for the same scope replaces that scope's agent list.

Examples:
  grove ext mcp install context7
  grove ext mcp install context7 --agent claude-acp --agent codex-acp --project .
  grove ext mcp install linear --buddy my-buddy")]
    Install {
        /// Name, or <source>/<name>
        mcp: String,
        #[command(flatten)]
        install: InstallArgs,
    },
    /// Take an MCP server away from the agents of one scope
    Uninstall {
        /// Name, or <source>/<name>
        mcp: String,
        /// The project scope to clear (default: global)
        #[arg(long, value_name = "PATH", conflicts_with = "buddy")]
        project: Option<String>,
        /// The Buddy scope to clear
        #[arg(long, value_name = "ID")]
        buddy: Option<String>,
    },
    /// Delete an MCP server you added with `mcp add`, everywhere
    #[command(visible_alias = "remove")]
    Rm {
        /// Name, or <source>/<name>
        mcp: String,
    },
    /// Connect to a remote MCP server and report its tools and sign-in state
    Status {
        /// Name, or <source>/<name>
        mcp: String,
    },
    /// Sign in to a remote MCP server with OAuth in the browser
    Login {
        /// Name, or <source>/<name>
        mcp: String,
        /// OAuth client id, when the server does not register clients itself
        #[arg(long)]
        client_id: Option<String>,
        /// OAuth client secret, with --client-id
        #[arg(long, requires = "client_id")]
        client_secret: Option<String>,
    },
    /// Forget the sign-in of a remote MCP server
    Logout {
        /// Name, or <source>/<name>
        mcp: String,
    },
}

#[derive(Args, Debug, Clone)]
#[group(required = true, multiple = false)]
pub struct RuntimeArgs {
    /// Remote server URL (streamable HTTP)
    #[arg(long)]
    url: Option<String>,
    /// npm package, run with npx
    #[arg(long, value_name = "PACKAGE")]
    npm: Option<String>,
    /// PyPI package, run with uvx
    #[arg(long, value_name = "PACKAGE")]
    pypi: Option<String>,
    /// OCI image, run with docker
    #[arg(long, value_name = "IMAGE")]
    oci: Option<String>,
}

#[derive(Args, Debug, Clone)]
pub struct InstallArgs {
    /// Agent to give it to, e.g. claude-acp; repeat for several (default: every
    /// installed agent). Ids are listed by `grove cli agents`
    #[arg(long = "agent", value_name = "ID", conflicts_with = "buddy")]
    agents: Vec<String>,
    /// Only for sessions in this project, instead of everywhere
    #[arg(long, value_name = "PATH", conflicts_with = "buddy")]
    project: Option<String>,
    /// Only for this Buddy
    #[arg(long, value_name = "ID")]
    buddy: Option<String>,
    /// A value for an --env / --header the server declared: NAME=VALUE; repeat
    #[arg(long = "set", value_name = "NAME=VALUE")]
    values: Vec<String>,
}

pub async fn run(ctx: &Ctx, command: McpCommand) -> Res {
    match command {
        McpCommand::Ls { installed: false } => {
            let items = explore(ctx, Some("mcp"), None, None).await?;
            if ctx.json_out(&items) {
                return Ok(());
            }
            let rows = items
                .as_array()
                .into_iter()
                .flatten()
                .map(|item| {
                    vec![
                        s(item, "name"),
                        s(item, "source"),
                        runtime_label(&item["manifest"]),
                        list(&item["installed_agents"]),
                        short(&s(item, "description"), 50),
                    ]
                })
                .collect();
            table(&["NAME", "SOURCE", "RUNS", "AGENTS", "DESCRIPTION"], rows);
            Ok(())
        }
        McpCommand::Ls { installed: true } => {
            let installs = redact(ctx.get("/extensions/mcp/install").await?);
            if ctx.json_out(&installs) {
                return Ok(());
            }
            let catalog = explore(ctx, Some("mcp"), None, None).await?;
            let rows = installs
                .as_array()
                .into_iter()
                .flatten()
                .map(|install| {
                    let name = catalog
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|item| {
                            s(item, "repo_key") == s(install, "repo_key")
                                && s(item, "repo_path") == s(install, "repo_path")
                        })
                        .map(|item| s(item, "name"))
                        .unwrap_or_else(|| s(install, "source_name"));
                    vec![
                        name,
                        s(install, "agent_id"),
                        scope_label(install),
                        if install["enabled"].as_bool() == Some(false) {
                            "off".into()
                        } else {
                            "on".into()
                        },
                    ]
                })
                .collect();
            table(&["NAME", "AGENT", "SCOPE", "ENABLED"], rows);
            Ok(())
        }
        McpCommand::Show { mcp } => {
            let item = find(ctx, &mcp).await?;
            if ctx.json_out(&item) {
                return Ok(());
            }
            println!("{} ({})", s(&item, "name"), s(&item, "source"));
            if !s(&item, "description").is_empty() {
                println!("{}", s(&item, "description"));
            }
            println!("Runs: {}", runtime_label(&item["manifest"]));
            let agents = list(&item["installed_agents"]);
            println!(
                "Installed for: {}",
                if agents.is_empty() {
                    "no agents"
                } else {
                    &agents
                }
            );
            println!(
                "\n{}",
                serde_json::to_string_pretty(&item["manifest"]).unwrap_or_default()
            );
            Ok(())
        }
        McpCommand::Add {
            name,
            runtime,
            version,
            args,
            env,
            headers,
            secret,
            description,
            install,
        } => {
            let manifest = manifest(
                &name,
                &runtime,
                version.as_deref(),
                &args,
                &env,
                &headers,
                secret,
                description.as_deref(),
            )?;
            let created = ctx
                .post("/extensions/mcp", json!({ "manifest": manifest }))
                .await?;
            let target = Target {
                repo_key: s(&created, "repo_key"),
                repo_path: s(&created, "repo_path"),
                name: name.clone(),
                remote: runtime.url.is_some(),
            };
            let summary = give(ctx, &target, install).await?;
            ctx.done(
                &json!({ "created": created, "installed": summary }),
                format!(
                    "Added MCP server '{name}' for {}{}",
                    summary["agents"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", "),
                    where_label(&summary)
                ),
            );
            Ok(())
        }
        McpCommand::Install { mcp, install } => {
            let item = find(ctx, &mcp).await?;
            let target = Target::of(&item);
            let summary = give(ctx, &target, install).await?;
            ctx.done(
                &summary,
                format!(
                    "Installed MCP server '{}' for {}{}",
                    target.name,
                    list(&summary["agents"]),
                    where_label(&summary)
                ),
            );
            Ok(())
        }
        McpCommand::Uninstall {
            mcp,
            project,
            buddy,
        } => {
            let item = find(ctx, &mcp).await?;
            let (scope, project_path) = scope(project.as_deref(), buddy.as_deref())?;
            let installs = ctx.get("/extensions/mcp/install").await?;
            let target = Target::of(&item);
            let mut existing = installs.as_array().into_iter().flatten().filter(|i| {
                s(i, "repo_key") == target.repo_key
                    && s(i, "repo_path") == target.repo_path
                    && s(i, "scope") == scope
                    && (scope != "project" || Some(s(i, "project_path")) == project_path.clone())
                    && (scope != "buddy"
                        || buddy
                            .as_deref()
                            .is_some_and(|b| s(i, "agent_id") == format!("buddy:{b}")))
            });
            let Some(first) = existing.next().cloned() else {
                return Err(format!(
                    "'{}' is not installed for that scope (see `grove ext mcp ls --installed`)",
                    target.name
                ));
            };
            // Saving an empty agent list clears the scope. A Buddy scope is
            // shared by every Buddy, so keep the others.
            let keep: Vec<String> = if scope == "buddy" {
                installs
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|i| {
                        s(i, "repo_key") == target.repo_key
                            && s(i, "repo_path") == target.repo_path
                            && s(i, "scope") == "buddy"
                            && s(i, "agent_id") != s(&first, "agent_id")
                    })
                    .map(|i| s(i, "agent_id"))
                    .collect()
            } else {
                Vec::new()
            };
            let result = ctx
                .post(
                    "/extensions/mcp/install",
                    json!({
                        "repo_key": target.repo_key,
                        "repo_path": target.repo_path,
                        "scope": scope,
                        "project_path": project_path,
                        "agent_ids": keep,
                        "runtime": first["runtime"],
                        "values": first["values"],
                    }),
                )
                .await?;
            ctx.done(&result, format!("Uninstalled MCP server '{}'", target.name));
            Ok(())
        }
        McpCommand::Rm { mcp } => {
            let item = find(ctx, &mcp).await?;
            let source_name = s(&item, "source");
            let sources = ctx.get("/skills/sources").await?;
            let source = sources
                .as_array()
                .into_iter()
                .flatten()
                .find(|source| s(source, "name") == source_name)
                .cloned()
                .unwrap_or(Value::Null);
            let own = s(&source, "management_mode") == "managed"
                && source["skill_count"].as_u64() == Some(0)
                && source["plugin_count"].as_u64() == Some(0)
                && source["mcp_count"].as_u64() == Some(1);
            if !own {
                return Err(format!(
                    "'{}' comes from the Source '{source_name}'. Uninstall it with \
                     `grove ext mcp uninstall`, or remove the whole Source with \
                     `grove ext source rm {source_name}`",
                    s(&item, "name")
                ));
            }
            let removed = ctx
                .delete(&format!("/skills/sources/{}", enc(&source_name)))
                .await?;
            ctx.done(
                &removed,
                format!("Deleted MCP server '{}'", s(&item, "name")),
            );
            Ok(())
        }
        McpCommand::Status { mcp } => {
            let item = find(ctx, &mcp).await?;
            let url = remote_url(&item)?;
            let headers = stored_headers(ctx, &item).await?;
            let summary = ctx
                .post(
                    "/extensions/mcp/probe",
                    json!({ "url": url, "headers": headers }),
                )
                .await?;
            if ctx.json_out(&summary) {
                return Ok(());
            }
            println!("{}: {}", s(&item, "name"), s(&summary, "status"));
            if let Some(info) = summary.get("server_info").filter(|v| !v.is_null()) {
                println!("Server: {} {}", s(info, "name"), s(info, "version"));
            }
            if !s(&summary, "auth_type").is_empty() {
                println!(
                    "Sign-in: {}{}",
                    s(&summary, "auth_type"),
                    if summary["has_credentials"].as_bool() == Some(true) {
                        " (signed in)"
                    } else {
                        ""
                    }
                );
            }
            if let Some(error) = summary["error"].as_str() {
                println!("Error: {error}");
            }
            Ok(())
        }
        McpCommand::Login {
            mcp,
            client_id,
            client_secret,
        } => {
            let item = find(ctx, &mcp).await?;
            let url = remote_url(&item)?;
            login(ctx, &s(&item, "name"), &url, client_id, client_secret).await
        }
        McpCommand::Logout { mcp } => {
            let item = find(ctx, &mcp).await?;
            let url = remote_url(&item)?;
            let result = ctx
                .post("/extensions/mcp/disconnect", json!({ "url": url }))
                .await?;
            let mut message = format!("Signed out of '{}'", s(&item, "name"));
            if let Some(warning) = result["warning"].as_str() {
                message.push_str(&format!(" ({warning})"));
            }
            ctx.done(&result, message);
            Ok(())
        }
    }
}

/// The MCP server an install writes to.
struct Target {
    repo_key: String,
    repo_path: String,
    name: String,
    remote: bool,
}

impl Target {
    fn of(item: &Value) -> Self {
        Target {
            repo_key: s(item, "repo_key"),
            repo_path: s(item, "repo_path"),
            name: s(item, "name"),
            remote: has(&item["manifest"], "remotes"),
        }
    }
}

/// Save one install and say what it covers.
async fn give(ctx: &Ctx, target: &Target, install: InstallArgs) -> Res<Value> {
    let (scope, project_path) = scope(install.project.as_deref(), install.buddy.as_deref())?;
    let agents = if let Some(buddy) = &install.buddy {
        // One scope holds every Buddy's install; saving it replaces them
        // all, so keep the Buddies that already have this server.
        let wanted = format!("buddy:{buddy}");
        let installs = ctx.get("/extensions/mcp/install").await?;
        let mut ids: Vec<String> = installs
            .as_array()
            .into_iter()
            .flatten()
            .filter(|i| {
                s(i, "repo_key") == target.repo_key
                    && s(i, "repo_path") == target.repo_path
                    && s(i, "scope") == "buddy"
            })
            .map(|i| s(i, "agent_id"))
            .filter(|id| id != &wanted)
            .collect();
        ids.push(wanted);
        ids
    } else if install.agents.is_empty() {
        let installed = ctx.get("/agents/installed").await?;
        let ids: Vec<String> = installed["agents"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| s(a, "id"))
            .collect();
        if ids.is_empty() {
            return Err("no agent is installed; install one first (`grove cli agents`)".into());
        }
        ids
    } else {
        install.agents
    };
    let mut values = Map::new();
    for pair in &install.values {
        let (name, value) = pair
            .split_once('=')
            .ok_or_else(|| format!("--set takes NAME=VALUE, got '{pair}'"))?;
        values.insert(name.trim().to_string(), Value::String(value.to_string()));
    }
    ctx.post(
        "/extensions/mcp/install",
        json!({
            "repo_key": target.repo_key,
            "repo_path": target.repo_path,
            "scope": scope,
            "project_path": project_path,
            "agent_ids": agents,
            "runtime": { "kind": if target.remote { "remote" } else { "package" }, "index": 0 },
            "values": values,
        }),
    )
    .await?;
    Ok(json!({ "scope": scope, "project_path": project_path, "agents": agents }))
}

fn scope(project: Option<&str>, buddy: Option<&str>) -> Res<(&'static str, Option<String>)> {
    Ok(match (project, buddy) {
        (_, Some(_)) => ("buddy", None),
        (Some(path), None) => ("project", Some(absolute(path)?)),
        (None, None) => ("global", None),
    })
}

fn where_label(summary: &Value) -> String {
    match summary["project_path"].as_str() {
        Some(path) => format!(" in {path}"),
        None => String::new(),
    }
}

fn scope_label(install: &Value) -> String {
    match s(install, "scope").as_str() {
        "project" => format!("project {}", s(install, "project_path")),
        other => other.to_string(),
    }
}

async fn login(
    ctx: &Ctx,
    name: &str,
    url: &str,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Res {
    let flow = ctx
        .post(
            "/extensions/mcp/authorize",
            json!({ "url": url, "client_id": client_id, "client_secret": client_secret }),
        )
        .await?;
    if s(&flow, "status") == "authorized" || s(&flow, "status") == "complete" {
        ctx.done(
            &flow,
            format!("'{name}' needs no sign-in, or is signed in already"),
        );
        return Ok(());
    }
    let id = s(&flow, "id");
    let Some(link) = flow["authorization_url"].as_str() else {
        return Err(flow["error"]
            .as_str()
            .unwrap_or("the server did not start a sign-in")
            .to_string());
    };
    eprintln!("Sign in to '{name}' in your browser:\n  {link}");
    if !ctx.conn.remote {
        let _ = open::that(link);
    }
    eprintln!("Waiting for the sign-in to finish (Ctrl-C to stop)…");
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let state = ctx
            .get(&format!("/extensions/mcp/auth/{}", enc(&id)))
            .await?;
        match s(&state, "status").as_str() {
            "pending" | "exchanging" => continue,
            "complete" => {
                ctx.done(&state, format!("Signed in to '{name}'"));
                return Ok(());
            }
            other => {
                return Err(format!(
                    "sign-in {other}{}",
                    state["error"]
                        .as_str()
                        .map(|e| format!(": {e}"))
                        .unwrap_or_default()
                ))
            }
        }
    }
}

async fn find(ctx: &Ctx, wanted: &str) -> Res<Value> {
    let items = explore(ctx, Some("mcp"), None, None).await?;
    pick(
        items.as_array().map(Vec::as_slice).unwrap_or(&[]),
        wanted,
        "mcp",
    )
    .cloned()
}

fn remote_url(item: &Value) -> Res<String> {
    item["manifest"]["remotes"][0]["url"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| {
            format!(
                "'{}' runs as a local package, not a remote server; only remote servers have a connection to check or sign in to",
                s(item, "name")
            )
        })
}

/// Values given with `--set` can be keys; print only that they are set.
fn redact(mut installs: Value) -> Value {
    for install in installs.as_array_mut().into_iter().flatten() {
        if let Some(values) = install.get_mut("values").and_then(Value::as_object_mut) {
            for value in values.values_mut() {
                *value = json!("<set>");
            }
        }
    }
    installs
}

/// The header values an install of this remote server was given, so a
/// check signs in the way agents will.
async fn stored_headers(ctx: &Ctx, item: &Value) -> Res<Map<String, Value>> {
    let installs = ctx.get("/extensions/mcp/install").await?;
    let names: Vec<String> = item["manifest"]["remotes"][0]["headers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|h| s(h, "name"))
        .collect();
    let values = installs
        .as_array()
        .into_iter()
        .flatten()
        .find(|i| {
            s(i, "repo_key") == s(item, "repo_key") && s(i, "repo_path") == s(item, "repo_path")
        })
        .and_then(|i| i["values"].as_object().cloned())
        .unwrap_or_default();
    Ok(values
        .into_iter()
        .filter(|(name, _)| names.contains(name))
        .collect())
}

fn has(manifest: &Value, key: &str) -> bool {
    manifest[key].as_array().is_some_and(|a| !a.is_empty())
}

fn list(value: &Value) -> String {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ")
}

fn runtime_label(manifest: &Value) -> String {
    if let Some(url) = manifest["remotes"][0]["url"].as_str() {
        return url.to_string();
    }
    let package = &manifest["packages"][0];
    match package["registryType"].as_str() {
        Some(kind) => format!("{kind} {}", s(package, "identifier")),
        None => String::new(),
    }
}

/// The server.json `mcp add` writes, in the shape Grove's own Add dialog uses.
#[allow(clippy::too_many_arguments)]
fn manifest(
    name: &str,
    runtime: &RuntimeArgs,
    version: Option<&str>,
    args: &[String],
    env: &[String],
    headers: &[String],
    secret: bool,
    description: Option<&str>,
) -> Res<Value> {
    let fields = |names: &[String]| -> Vec<Value> {
        names
            .iter()
            .map(|n| json!({ "name": n.trim(), "isRequired": true, "isSecret": secret }))
            .collect()
    };
    let mut doc = json!({
        "$schema": SERVER_SCHEMA,
        "name": name,
        "description": description.unwrap_or(""),
        "version": version.unwrap_or("unknown"),
    });
    if let Some(url) = &runtime.url {
        if !env.is_empty() || !args.is_empty() {
            return Err("--env and --arg are for packages; a remote server takes --header".into());
        }
        let mut remote = json!({ "type": "streamable-http", "url": url });
        if !headers.is_empty() {
            remote["headers"] = Value::Array(fields(headers));
        }
        doc["remotes"] = json!([remote]);
        return Ok(doc);
    }
    if !headers.is_empty() {
        return Err("--header is for remote servers; a package takes --env".into());
    }
    let (registry, identifier) = match (&runtime.npm, &runtime.pypi, &runtime.oci) {
        (Some(p), _, _) => ("npm", p),
        (_, Some(p), _) => ("pypi", p),
        (_, _, Some(p)) => ("oci", p),
        _ => return Err("give one of --url, --npm, --pypi or --oci".into()),
    };
    let mut package = json!({ "registryType": registry, "identifier": identifier });
    if let Some(version) = version {
        package["version"] = json!(version);
    }
    if !env.is_empty() {
        package["environmentVariables"] = Value::Array(fields(env));
    }
    if !args.is_empty() {
        package["packageArguments"] =
            Value::Array(args.iter().map(|a| json!({ "value": a })).collect());
    }
    doc["packages"] = json!([package]);
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime(url: Option<&str>, npm: Option<&str>) -> RuntimeArgs {
        RuntimeArgs {
            url: url.map(String::from),
            npm: npm.map(String::from),
            pypi: None,
            oci: None,
        }
    }

    #[test]
    fn writes_a_package_server_json() {
        let doc = manifest(
            "ctx",
            &runtime(None, Some("@upstash/context7-mcp")),
            Some("1.0.0"),
            &["--port".into(), "0".into()],
            &["API_KEY".into()],
            &[],
            true,
            None,
        )
        .unwrap();
        let package = &doc["packages"][0];
        assert_eq!(package["registryType"], "npm");
        assert_eq!(package["identifier"], "@upstash/context7-mcp");
        assert_eq!(package["version"], "1.0.0");
        assert_eq!(package["environmentVariables"][0]["isSecret"], true);
        assert_eq!(package["packageArguments"][1]["value"], "0");
        assert!(doc.get("remotes").is_none());
    }

    #[test]
    fn writes_a_remote_server_json_and_refuses_mixed_options() {
        let doc = manifest(
            "gh",
            &runtime(Some("https://x/mcp"), None),
            None,
            &[],
            &[],
            &["Authorization".into()],
            false,
            Some("GitHub"),
        )
        .unwrap();
        assert_eq!(doc["remotes"][0]["url"], "https://x/mcp");
        assert_eq!(doc["remotes"][0]["headers"][0]["name"], "Authorization");
        assert!(manifest(
            "gh",
            &runtime(Some("https://x/mcp"), None),
            None,
            &[],
            &["KEY".into()],
            &[],
            false,
            None
        )
        .is_err());
    }
}
