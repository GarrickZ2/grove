//! CLI 模块

pub mod acp;
pub mod chat;
pub mod diff;
pub mod ext;
#[cfg(not(windows))]
pub mod fp;
pub mod hooks;
pub mod ios;
pub mod launcher;
pub mod mcp;
pub mod mcp_bridge;
pub mod migrate;
pub mod web;

#[cfg(feature = "gui")]
pub mod gui;
#[cfg(feature = "gui")]
pub mod gui_launch;
#[cfg(feature = "gui")]
pub mod gui_machine_login;
#[cfg(feature = "gui")]
pub mod gui_save;
#[cfg(feature = "gui")]
pub mod gui_setup;

use clap::{Parser, Subcommand};

use crate::storage::config::LastLaunch;

#[derive(Parser)]
#[command(name = "grove")]
#[command(version)]
#[command(about = "A Context Harness for every coding agent")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Commands>,
}

#[derive(Subcommand)]
pub enum Commands {
    /// Open Grove in this terminal: projects, tasks and sessions with the chat
    Tui {
        /// Connect to a Grove on another machine (e.g. http://devbox.lan:3001),
        /// signing in with its passkey
        #[arg(long, value_name = "URL")]
        remote: Option<String>,
    },
    /// Check for a new Grove release now and install it without prompting
    /// (Grove.app made by `grove app install` is updated with it)
    Upgrade,
    /// Open Grove.app, making it from this command-line tool first if needed
    /// (macOS). `grove app install` / `grove app uninstall` manage it.
    App {
        #[command(subcommand)]
        action: Option<AppAction>,
    },
    /// Wait for Grove to quit, update it, open it again (started by the app's
    /// "Restart to update").
    #[command(name = "__update-helper", hide = true)]
    UpdateHelper {
        #[arg(long)]
        pid: u32,
        #[arg(long)]
        method: String,
        #[arg(long)]
        binary: std::path::PathBuf,
        #[arg(long)]
        app: Option<std::path::PathBuf>,
        #[arg(long)]
        reopen_app: bool,
        /// How to start Grove again when not reopening the app
        #[arg(last = true)]
        relaunch: Vec<String>,
    },
    /// Download Grove apps for your devices
    Device {
        #[command(subcommand)]
        command: DeviceCommand,
    },
    /// Send hook notifications
    Hooks {
        #[command(subcommand)]
        level: hooks::HookLevel,
    },
    /// Grove's MCP server over stdio. Inside a Task: that Task's tools for its
    /// Agent. Elsewhere (or with `serve`): Grove MCP, the tools an outside app
    /// uses to manage Projects, Tasks and Sessions, served by the running Grove.
    Mcp {
        #[command(subcommand)]
        action: Option<McpAction>,
    },
    /// Stdio↔HTTP bridge for the agent_graph MCP. Used by ACP agents whose
    /// MCP client doesn't accept ACP-injected MCP servers (e.g. Trae) — the
    /// user wires `command = "grove", args = ["mcp-bridge"]` into the agent's
    /// own MCP config; the bridge inherits `GROVE_MCP_TOKEN` / `GROVE_MCP_PORT`
    /// from the parent agent process and forwards stdio JSON-RPC to the
    /// running Grove server's HTTP MCP listener.
    McpBridge {
        /// Loopback MCP route to proxy (for example `mcp` or `memory-mcp`).
        #[arg(long, default_value = "mcp")]
        route: String,
    },
    /// Interactive file picker using fzf
    Fp,
    /// Start the web UI server (API + frontend)
    Web {
        /// Port to listen on
        #[arg(short, long, default_value_t = web::DEFAULT_PORT)]
        port: u16,
        /// Don't automatically open browser
        #[arg(long)]
        no_open: bool,
        /// Development mode (run Vite dev server with HMR)
        #[arg(long)]
        dev: bool,
        /// Connect to a remote Grove server instead of starting a local one.
        /// The local web server will only serve the frontend; all API calls
        /// will be proxied/directed to this URL (e.g. http://192.168.1.5:3001).
        #[arg(long, value_name = "URL")]
        remote_url: Option<String>,
    },
    /// Open diff review for a task in the browser
    Diff {
        /// Task ID (defaults to GROVE_TASK_ID env var)
        task_id: Option<String>,
        /// Port for the web server
        #[arg(short, long, default_value_t = web::DEFAULT_PORT)]
        port: u16,
    },
    /// Start the GUI desktop application (native window)
    Gui {
        /// Port for the internal API server
        #[arg(short, long, default_value_t = 3001)]
        port: u16,
        /// Connect to a remote Grove server instead of starting a local one.
        /// The Tauri window will load the remote URL directly without starting
        /// a local API server (e.g. http://192.168.1.5:3001).
        #[arg(long, value_name = "URL")]
        remote_url: Option<String>,
    },
    /// Talk to agents from the terminal: sessions, targets, agents, streaming
    Cli(chat::CliArgs),
    /// Manage Extensions (Sources, Skills, MCP servers, Plugins) and develop
    /// plugins
    Ext(Box<ext::ExtArgs>),
    /// Run the Grove server headless (no browser). `grove cli` starts this in
    /// the background when no server is running.
    #[command(hide = true)]
    Serve {
        /// Port to listen on
        #[arg(short, long, default_value_t = web::DEFAULT_PORT)]
        port: u16,
    },
    /// Start an interactive ACP chat session with an AI agent
    Acp {
        /// Agent name (e.g., "claude")
        agent: String,
        /// Working directory
        #[arg(long, default_value = ".")]
        cwd: String,
    },
    /// Let your phone and other machines connect to this Grove (LAN, passkey-protected).
    /// Formerly `grove mobile`.
    #[command(name = "remote", alias = "mobile")]
    Mobile {
        /// Port to listen on
        #[arg(short, long, default_value_t = web::DEFAULT_PORT)]
        port: u16,
        /// Don't automatically open browser
        #[arg(long)]
        no_open: bool,
        /// Enable TLS (auto-generates self-signed cert if --cert/--key not provided)
        #[arg(long)]
        tls: bool,
        /// Path to TLS certificate file (PEM). Implies --tls
        #[arg(long, requires = "key")]
        cert: Option<String>,
        /// Path to TLS private key file (PEM). Implies --tls
        #[arg(long, requires = "cert")]
        key: Option<String>,
        /// Bind to a specific host address (default: auto-detected LAN IP)
        #[arg(long, conflicts_with_all = ["private", "public"])]
        host: Option<String>,
        /// Bind to 0.0.0.0 (all interfaces)
        #[arg(long, conflicts_with_all = ["private", "host"])]
        public: bool,
        /// Bind to localhost only (127.0.0.1); disables LAN access
        #[arg(long, conflicts_with_all = ["host", "public"])]
        private: bool,
        /// Read the passkey from this file instead of prompting, so it stays
        /// the same across restarts (for launchd/systemd). The file must be
        /// readable by its owner only (chmod 600).
        #[arg(long, value_name = "PATH")]
        passkey_file: Option<String>,
    },
    /// Migrate storage to the latest format. Same flow that runs at startup —
    /// safe to invoke manually if a previous run was interrupted.
    Migrate {
        /// Remove legacy files that have already been migrated to SQLite.
        #[arg(long)]
        prune: bool,
    },
    /// Register a project in Grove
    Register {
        /// Path to the project (defaults to current directory)
        path: Option<String>,
    },
    /// Remove a project from Grove
    Remove {
        /// Path to the project (defaults to current directory)
        path: Option<String>,
    },
}

impl Commands {
    /// Remote clients use the server's config and must not initialize local state.
    pub fn needs_local_storage(&self) -> bool {
        matches!(
            self,
            Self::Tui { remote: None }
                | Self::Serve { .. }
                | Self::Mobile { .. }
                | Self::Web {
                    remote_url: None,
                    ..
                }
                | Self::Gui {
                    remote_url: None,
                    ..
                }
        )
    }

    /// The command line that starts this mode again after a restart to
    /// update (`None` for commands that serve no window). The page that asked
    /// for the restart reloads itself, so no new browser tab is opened.
    pub fn relaunch_args(&self) -> Option<Vec<String>> {
        let mut args = Vec::new();
        match self {
            Commands::Web {
                port,
                dev,
                remote_url,
                ..
            } => {
                args.extend(["web".into(), "--port".into(), port.to_string()]);
                args.push("--no-open".into());
                if *dev {
                    args.push("--dev".into());
                }
                if let Some(url) = remote_url {
                    args.extend(["--remote-url".into(), url.clone()]);
                }
            }
            Commands::Gui { port, remote_url } => {
                args.extend(["gui".into(), "--port".into(), port.to_string()]);
                if let Some(url) = remote_url {
                    args.extend(["--remote-url".into(), url.clone()]);
                }
            }
            Commands::Serve { port } => {
                args.extend(["serve".into(), "--port".into(), port.to_string()]);
            }
            Commands::Mobile {
                port,
                tls,
                cert,
                key,
                host,
                public,
                private,
                passkey_file,
                ..
            } => {
                args.extend(["remote".into(), "--port".into(), port.to_string()]);
                args.push("--no-open".into());
                if *tls {
                    args.push("--tls".into());
                }
                for (flag, value) in [
                    ("--cert", cert),
                    ("--key", key),
                    ("--host", host),
                    ("--passkey-file", passkey_file),
                ] {
                    if let Some(value) = value {
                        args.extend([flag.into(), value.clone()]);
                    }
                }
                if *public {
                    args.push("--public".into());
                }
                if *private {
                    args.push("--private".into());
                }
            }
            _ => return None,
        }
        Some(args)
    }

    /// 将启动模式命令转换为 `LastLaunch`（非启动模式命令返回 None）
    pub fn to_last_launch(&self) -> Option<LastLaunch> {
        match self {
            Commands::Tui { remote: None } => Some(LastLaunch::Tui),
            Commands::Web {
                port,
                no_open,
                dev,
                remote_url: None,
            } => Some(LastLaunch::Web {
                port: *port,
                no_open: *no_open,
                dev: *dev,
                remote_url: None,
            }),
            Commands::Mobile {
                port,
                no_open,
                tls,
                cert,
                key,
                host,
                public,
                private,
                passkey_file,
            } => Some(LastLaunch::Mobile {
                port: *port,
                no_open: *no_open,
                tls: *tls,
                cert: cert.clone(),
                key: key.clone(),
                host: host.clone(),
                public: *public,
                private: *private,
                passkey_file: passkey_file.clone(),
            }),
            Commands::Gui {
                port,
                remote_url: None,
            } => Some(LastLaunch::Gui {
                port: *port,
                remote_url: None,
            }),
            _ => None,
        }
    }
}

impl LastLaunch {
    /// 将 `LastLaunch` 转换回 `Commands` 以便统一调度
    pub fn to_command(&self) -> Commands {
        match self {
            LastLaunch::Tui => Commands::Tui { remote: None },
            LastLaunch::Web {
                port,
                no_open,
                dev,
                remote_url,
            } => Commands::Web {
                port: *port,
                no_open: *no_open,
                dev: *dev,
                remote_url: remote_url.clone(),
            },
            LastLaunch::Mobile {
                port,
                no_open,
                tls,
                cert,
                key,
                host,
                public,
                private,
                passkey_file,
            } => Commands::Mobile {
                port: *port,
                no_open: *no_open,
                tls: *tls,
                cert: cert.clone(),
                key: key.clone(),
                host: host.clone(),
                public: *public,
                private: *private,
                passkey_file: passkey_file.clone(),
            },
            LastLaunch::Gui { port, remote_url } => Commands::Gui {
                port: *port,
                remote_url: remote_url.clone(),
            },
        }
    }
}

#[derive(Subcommand)]
pub enum AppAction {
    /// Make Grove.app in Applications from this command-line tool. It opens
    /// like any app, and updates with the tool (`grove upgrade`, or "Restart
    /// to update" in the app).
    Install {
        /// Replace a Grove.app that was not made this way (the DMG build)
        #[arg(long)]
        force: bool,
        /// Only rebuild an app made this way; make none
        #[arg(long, hide = true)]
        sync: bool,
        /// The app to rebuild with `--sync` (default: the one in Applications)
        #[arg(long, hide = true, requires = "sync")]
        path: Option<std::path::PathBuf>,
    },
    /// Remove the Grove.app made by `grove app install`
    Uninstall,
}

#[derive(Subcommand)]
pub enum DeviceCommand {
    /// Download the latest released iOS IPA to Downloads (install it with your preferred tool)
    Ios,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_clients_skip_local_startup_and_launch_persistence() {
        for args in [
            vec!["grove", "gui", "--remote-url", "http://remote:3001"],
            vec!["grove", "web", "--remote-url", "http://remote:3001"],
        ] {
            let command = Cli::try_parse_from(args).unwrap().command.unwrap();
            assert!(!command.needs_local_storage());
            assert!(command.to_last_launch().is_none());
        }
    }

    #[test]
    fn local_surfaces_keep_local_startup_and_launch_persistence() {
        for surface in ["tui", "gui", "web", "mobile"] {
            let command = Cli::try_parse_from(["grove", surface])
                .unwrap()
                .command
                .unwrap();
            assert!(command.needs_local_storage());
            assert!(command.to_last_launch().is_some());
        }
    }
}

#[derive(Subcommand, Debug, Clone)]
pub enum McpAction {
    /// Serve Grove MCP to the app that started this (Claude Code, Codex,
    /// Cursor, …). Needs Grove running on this computer.
    Serve,
}

#[cfg(test)]
mod relaunch_tests {
    use super::*;
    use clap::Parser;

    fn relaunch(line: &[&str]) -> Option<Vec<String>> {
        let cli = Cli::try_parse_from(std::iter::once("grove").chain(line.iter().copied()))
            .expect("parses");
        cli.command.expect("a command").relaunch_args()
    }

    #[test]
    fn relaunch_args_start_the_same_mode_again() {
        for line in [
            &["web", "--port", "3002", "--no-open"][..],
            &["web", "--port", "3001", "--no-open", "--dev"][..],
            &["gui", "--port", "3005"][..],
            &["gui", "--port", "3001", "--remote-url", "http://box:3001"][..],
            &["serve", "--port", "3009"][..],
            &[
                "remote",
                "--port",
                "3001",
                "--no-open",
                "--tls",
                "--private",
            ][..],
        ] {
            let args = relaunch(line).unwrap();
            assert_eq!(args, line, "{line:?}");
            // And what they say parses back to the same thing.
            assert_eq!(
                relaunch(&args.iter().map(String::as_str).collect::<Vec<_>>()),
                Some(args)
            );
        }
        // A plain `grove web` does not open a second tab when it comes back.
        assert_eq!(
            relaunch(&["web"]).unwrap(),
            ["web", "--port", &web::DEFAULT_PORT.to_string(), "--no-open"]
        );
        assert_eq!(relaunch(&["tui"]), None);
    }
}
