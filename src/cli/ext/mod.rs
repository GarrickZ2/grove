//! `grove ext` — manage Extensions from the terminal: Sources, Skills, MCP
//! servers and Plugins, and the plugin developer loop (new, link, SDK update,
//! restart).
//!
//! A client of the Grove server like `grove cli`: every command is a REST
//! call, so the GUI sees changes at once and `--remote` manages another
//! machine. Nothing here reads or writes `~/.grove` itself.

mod mcp;
mod plugin;
mod skill;
mod source;

use clap::{Args, Subcommand};
use serde_json::Value;

use crate::cli::chat::conn::{self, Conn};

const EXT_HELP: &str = "\
Extensions are what agents get beyond themselves:
  source   where Skills, MCP servers and Plugins come from (a git repo or a folder)
  skill    instructions (SKILL.md) linked into agents' skill folders
  mcp      MCP servers given to agents as tools
  plugin   Grove plugins: panels, backends, MCP servers, skills; and plugin development

Every command talks to the running Grove server (started in the background
if none is running) and prints a short table, or the server's JSON with --json.

Examples:
  grove ext ls                                  # everything, installed or not
  grove ext ls --kind mcp --search github
  grove ext source add https://github.com/anthropics/skills
  grove ext skill install pdf
  grove ext mcp add context7 --npm @upstash/context7-mcp
  grove ext plugin new my-panel && cd my-panel && npm install && npm run dev
";

#[derive(Args, Debug, Clone)]
#[command(after_help = EXT_HELP)]
pub struct ExtArgs {
    /// Manage the Grove on another machine (e.g. http://devbox.lan:3001),
    /// signing in with its passkey the first time
    #[arg(long, global = true, value_name = "URL")]
    pub remote: Option<String>,
    /// Print the server's JSON instead of a table
    #[arg(long, global = true)]
    pub json: bool,
    #[command(subcommand)]
    pub command: ExtCommand,
}

// Parsed once per run; boxing the big variant buys nothing.
#[allow(clippy::large_enum_variant)]
#[derive(Subcommand, Debug, Clone)]
pub enum ExtCommand {
    /// List every Extension Grove knows of: Skills, MCP servers and Plugins,
    /// from all Sources, with whether each is installed
    #[command(visible_alias = "list")]
    Ls {
        /// Only this kind
        #[arg(long, value_enum)]
        kind: Option<Kind>,
        /// Only names or descriptions containing this text
        #[arg(long, short)]
        search: Option<String>,
        /// Only Extensions from this Source
        #[arg(long)]
        source: Option<String>,
    },
    /// Sources: git repos or local folders Grove scans for Skills, MCP servers
    /// (server.json) and Plugins (plugin.json)
    Source {
        #[command(subcommand)]
        command: source::SourceCommand,
    },
    /// Skills: SKILL.md folders, installed by linking them into agents' skill
    /// folders (globally or for one project)
    Skill {
        #[command(subcommand)]
        command: skill::SkillCommand,
    },
    /// MCP servers: define one (npm / PyPI / OCI package or remote URL) and
    /// give it to agents
    Mcp {
        #[command(subcommand)]
        command: mcp::McpCommand,
    },
    /// Plugins: install, review and approve, update, run; and develop your own
    /// (new, link, sdk update, restart)
    #[command(after_help = plugin::PLUGIN_HELP)]
    Plugin {
        #[command(subcommand)]
        command: plugin::PluginCommand,
    },
}

#[derive(clap::ValueEnum, Debug, Clone, Copy)]
pub enum Kind {
    Skill,
    Mcp,
    Plugin,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Skill => "skill",
            Kind::Mcp => "mcp",
            Kind::Plugin => "plugin",
        }
    }
}

/// What every command works with: the server, and how to print.
pub(crate) struct Ctx {
    pub conn: Conn,
    pub json: bool,
}

type Res<T = ()> = std::result::Result<T, String>;

impl Ctx {
    async fn req(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Res<Value> {
        self.conn
            .request(method, &format!("/api/v1{path}"), body.as_ref())
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn get(&self, path: &str) -> Res<Value> {
        self.req(reqwest::Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: Value) -> Res<Value> {
        self.req(reqwest::Method::POST, path, Some(body)).await
    }

    pub async fn delete(&self, path: &str) -> Res<Value> {
        self.req(reqwest::Method::DELETE, path, None).await
    }

    /// With `--json`, print `value` and report true; the caller prints its
    /// own human form otherwise.
    pub fn json_out(&self, value: &Value) -> bool {
        if self.json {
            println!(
                "{}",
                serde_json::to_string_pretty(value).unwrap_or_default()
            );
        }
        self.json
    }

    /// Print a one-line result, or `value` as JSON.
    pub fn done(&self, value: &Value, message: impl std::fmt::Display) {
        if !self.json_out(value) {
            println!("{message}");
        }
    }
}

pub fn execute(args: ExtArgs) {
    let runtime = tokio::runtime::Runtime::new().expect("Failed to create tokio runtime");
    if let Err(message) = runtime.block_on(run(args)) {
        eprintln!("grove ext: {message}");
        std::process::exit(1);
    }
}

async fn run(args: ExtArgs) -> Res {
    let conn = match &args.remote {
        Some(url) => conn::connect_remote(url).await,
        None => conn::connect_local().await,
    };
    let mut conn = conn.map_err(|e| e.to_string())?;
    conn.ensure_authorized().await.map_err(|e| e.to_string())?;
    let ctx = Ctx {
        conn,
        json: args.json,
    };
    match args.command {
        ExtCommand::Ls {
            kind,
            search,
            source,
        } => list(&ctx, kind, search, source).await,
        ExtCommand::Source { command } => source::run(&ctx, command).await,
        ExtCommand::Skill { command } => skill::run(&ctx, command).await,
        ExtCommand::Mcp { command } => mcp::run(&ctx, command).await,
        ExtCommand::Plugin { command } => plugin::run(&ctx, command).await,
    }
}

async fn list(
    ctx: &Ctx,
    kind: Option<Kind>,
    search: Option<String>,
    source: Option<String>,
) -> Res {
    let items = explore(
        ctx,
        kind.map(Kind::as_str),
        search.as_deref(),
        source.as_deref(),
    )
    .await?;
    if ctx.json_out(&items) {
        return Ok(());
    }
    let rows: Vec<Vec<String>> = items
        .as_array()
        .into_iter()
        .flatten()
        .map(|item| {
            vec![
                s(item, "kind"),
                s(item, "name"),
                s(item, "source"),
                s(item, "install_status"),
                short(&s(item, "description"), 60),
            ]
        })
        .collect();
    table(&["KIND", "NAME", "SOURCE", "STATUS", "DESCRIPTION"], rows);
    Ok(())
}

/// The unified catalog, `GET /extensions/explore`.
pub(crate) async fn explore(
    ctx: &Ctx,
    kind: Option<&str>,
    search: Option<&str>,
    source: Option<&str>,
) -> Res<Value> {
    let mut query = Vec::new();
    if let Some(kind) = kind {
        query.push(format!("kind={}", enc(kind)));
    }
    if let Some(search) = search {
        query.push(format!("search={}", enc(search)));
    }
    if let Some(source) = source {
        query.push(format!("source={}", enc(source)));
    }
    let path = if query.is_empty() {
        "/extensions/explore".to_string()
    } else {
        format!("/extensions/explore?{}", query.join("&"))
    };
    ctx.get(&path).await
}

/// Pick one catalog entry by `name` or `source/name`. Case-insensitive; an
/// ambiguous name lists the candidates.
pub(crate) fn pick<'a>(items: &'a [Value], wanted: &str, what: &str) -> Res<&'a Value> {
    let lower = wanted.to_lowercase();
    let matches: Vec<&Value> = items
        .iter()
        .filter(|item| {
            let name = s(item, "name").to_lowercase();
            let source = s(item, "source").to_lowercase();
            name == lower || format!("{source}/{name}") == lower
        })
        .collect();
    match matches.as_slice() {
        [one] => Ok(one),
        [] => Err(format!(
            "no {what} named '{wanted}' (see `grove ext ls --kind {what}`)"
        )),
        many => Err(format!(
            "'{wanted}' matches {} {what}s; name one as <source>/<name>: {}",
            many.len(),
            many.iter()
                .map(|item| format!("{}/{}", s(item, "source"), s(item, "name")))
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

/// A string field, or "" when absent.
pub(crate) fn s(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

pub(crate) fn short(text: &str, max: usize) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    if line.chars().count() <= max {
        return line.to_string();
    }
    let cut: String = line.chars().take(max.saturating_sub(1)).collect();
    format!("{cut}…")
}

/// Print rows under headers, columns padded to their widest cell.
pub(crate) fn table(headers: &[&str], rows: Vec<Vec<String>>) {
    if rows.is_empty() {
        println!("(none)");
        return;
    }
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count()).collect();
    for row in &rows {
        for (i, cell) in row.iter().enumerate() {
            widths[i] = widths[i].max(cell.chars().count());
        }
    }
    let line = |cells: Vec<String>| {
        let last = cells.len() - 1;
        let text: Vec<String> = cells
            .into_iter()
            .enumerate()
            .map(|(i, cell)| {
                if i == last {
                    cell
                } else {
                    let pad = widths[i] - cell.chars().count();
                    format!("{cell}{}", " ".repeat(pad))
                }
            })
            .collect();
        println!("{}", text.join("  ").trim_end());
    };
    line(headers.iter().map(|h| h.to_string()).collect());
    for row in rows {
        line(row);
    }
}

/// Percent-encode one URL path segment or query value.
pub(crate) fn enc(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Percent-encode a path that keeps its `/` separators.
pub(crate) fn enc_path(text: &str) -> String {
    text.split('/').map(enc).collect::<Vec<_>>().join("/")
}

/// An absolute path for the server, which may run in another directory.
pub(crate) fn absolute(path: &str) -> Res<String> {
    let expanded = crate::storage::workspace::expand_tilde(path);
    let path = std::path::Path::new(&expanded);
    let full = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join(path)
    };
    Ok(dunce::canonicalize(&full)
        .unwrap_or(full)
        .display()
        .to_string())
}

/// Approving what runs on this machine is the user's own decision: only from
/// a person at a terminal, never from inside a Task where an agent runs.
pub(crate) fn require_person(action: &str) -> Res {
    use std::io::IsTerminal;
    if std::env::var_os("GROVE_TASK_ID").is_some() {
        return Err(format!(
            "{action} is not available inside a Grove Task, where agents run. \
             Ask the user to do it in Grove › Extensions, or in a terminal outside any Task."
        ));
    }
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        return Err(format!(
            "{action} asks the user to confirm, so it needs an interactive terminal. \
             Ask the user to run it, or to use Grove › Extensions."
        ));
    }
    Ok(())
}

/// Ask a yes/no question on the terminal.
pub(crate) fn confirm(question: &str) -> bool {
    use std::io::Write;
    print!("{question} [y/N] ");
    let _ = std::io::stdout().flush();
    let mut answer = String::new();
    if std::io::stdin().read_line(&mut answer).is_err() {
        return false;
    }
    matches!(answer.trim().to_lowercase().as_str(), "y" | "yes")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_segments_and_keeps_path_separators() {
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
        assert_eq!(enc_path("skills/my skill"), "skills/my%20skill");
    }

    #[test]
    fn picks_by_name_or_source_and_reports_ambiguity() {
        let items = vec![
            json!({"name": "pdf", "source": "anthropic"}),
            json!({"name": "pdf", "source": "mine"}),
            json!({"name": "docx", "source": "anthropic"}),
        ];
        assert_eq!(s(pick(&items, "DOCX", "skill").unwrap(), "name"), "docx");
        assert_eq!(
            s(pick(&items, "mine/pdf", "skill").unwrap(), "source"),
            "mine"
        );
        let err = pick(&items, "pdf", "skill").unwrap_err();
        assert!(err.contains("anthropic/pdf") && err.contains("mine/pdf"));
        assert!(pick(&items, "nope", "skill").is_err());
    }

    #[test]
    fn every_command_parses_and_has_help() {
        use clap::CommandFactory;
        crate::cli::Cli::command().debug_assert();
    }
}
