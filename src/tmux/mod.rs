pub mod layout;

use std::process::Command;

use crate::error::{GroveError, Result};

/// A short-lived package discovery process. Keep it in its own process group
/// so cancelling npx/uvx also terminates the MCP subprocess they launched.
pub(crate) struct McpProbeProcess {
    pub child: tokio::process::Child,
    process_tree: crate::platform::ProcessTree,
    cleanup_args: Option<Vec<String>>,
}

impl Drop for McpProbeProcess {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.child.id() {
            // This group was created exclusively for this probe below.
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
        self.process_tree.terminate();
        let _ = self.child.start_kill();
        if let (Some(args), Ok(runtime)) = (
            self.cleanup_args.take(),
            tokio::runtime::Handle::try_current(),
        ) {
            runtime.spawn(async move {
                let mut command = tokio::process::Command::new("docker");
                command
                    .args(args)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .kill_on_drop(true);
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(5), command.status()).await;
            });
        }
    }
}

pub(crate) fn spawn_mcp_probe(
    config: &crate::storage::extensions::ResolvedMcpConfig,
    cwd: &std::path::Path,
    cleanup_args: Option<Vec<String>>,
) -> std::io::Result<McpProbeProcess> {
    use std::process::Stdio;
    let mut command = tokio::process::Command::new(crate::check::program_path(
        config.command.as_deref().unwrap_or_default(),
    ));
    command
        .args(&config.args)
        .envs(&config.env)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let child = command.spawn()?;
    Ok(McpProbeProcess {
        process_tree: crate::platform::ProcessTree::adopt(&child),
        child,
        cleanup_args,
    })
}

fn npx_command(args: Vec<String>) -> tokio::process::Command {
    let (program, args) = crate::platform::stdio_server_launch("npx", args);
    let mut command = tokio::process::Command::new(crate::check::program_path(&program));
    command.args(args);
    command
}

/// Run an npx package to completion. Anything it daemonizes outlives this call.
pub(crate) async fn run_npx(
    args: Vec<String>,
    env: &std::collections::HashMap<String, String>,
    cwd: &std::path::Path,
    stdin: Option<String>,
    timeout: std::time::Duration,
) -> std::io::Result<std::process::Output> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let mut child = npx_command(args)
        .envs(env)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let input = child.stdin.take();
    let finished = async move {
        if let (Some(mut input), Some(stdin)) = (input, stdin) {
            input.write_all(stdin.as_bytes()).await?;
        }
        child.wait_with_output().await
    };
    tokio::time::timeout(timeout, finished)
        .await
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))
        .and_then(|output| output)
}

/// Start an npx package that talks over stdio.
pub(crate) fn spawn_npx_stdio(
    args: Vec<String>,
    cwd: &std::path::Path,
) -> std::io::Result<tokio::process::Child> {
    use std::process::Stdio;
    npx_command(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
}

/// Start exactly the executable approved for a Grove App, without a shell.
pub(crate) fn spawn_app_command(
    path: &str,
    args: &[String],
    cwd: &std::path::Path,
) -> std::io::Result<tokio::process::Child> {
    use std::process::Stdio;
    let mut command = tokio::process::Command::new(path);
    command
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for key in [
        "PATH",
        "HOME",
        "USERPROFILE",
        "SYSTEMROOT",
        "TMPDIR",
        "TEMP",
        "LANG",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    crate::platform::detach_from_terminal(command.as_std_mut());
    command.spawn()
}

/// Session 环境变量
#[derive(Debug, Clone, Default)]
pub struct SessionEnv {
    /// Task ID (slug)
    pub task_id: String,
    /// Task 名称 (人类可读)
    pub task_name: String,
    /// 当前分支
    pub branch: String,
    /// 目标分支
    pub target: String,
    /// Worktree 路径
    pub worktree: String,
    /// 项目名称
    pub project_name: String,
    /// 主仓库路径
    pub project_path: String,
}

impl SessionEnv {
    /// 生成 shell export 前缀，用于在 zellij KDL layout 中注入环境变量
    ///
    /// 返回格式: `export GROVE_TASK_ID='val' GROVE_BRANCH='val' ...; `
    pub fn shell_export_prefix(&self) -> String {
        let vars = [
            ("GROVE_TASK_ID", &self.task_id),
            ("GROVE_TASK_NAME", &self.task_name),
            ("GROVE_BRANCH", &self.branch),
            ("GROVE_TARGET", &self.target),
            ("GROVE_WORKTREE", &self.worktree),
            ("GROVE_PROJECT_NAME", &self.project_name),
            ("GROVE_PROJECT", &self.project_path),
        ];
        let parts: Vec<String> = vars
            .iter()
            .map(|(k, v)| format!("{}='{}'", k, v.replace('\'', "'\\''")))
            .collect();
        format!("export {}; ", parts.join(" "))
    }
}

/// 创建 session (后台)
/// 执行: tmux new-session -d -s {name} -c {path} -e VAR=value ...
pub fn create_session(name: &str, working_dir: &str, env: Option<&SessionEnv>) -> Result<()> {
    let mut args = vec![
        "new-session".to_string(),
        "-d".to_string(),
        "-s".to_string(),
        name.to_string(),
        "-c".to_string(),
        working_dir.to_string(),
    ];

    // 注入环境变量 (tmux 3.0+)
    if let Some(env) = env {
        args.push("-e".to_string());
        args.push(format!("GROVE_TASK_ID={}", env.task_id));
        args.push("-e".to_string());
        args.push(format!("GROVE_TASK_NAME={}", env.task_name));
        args.push("-e".to_string());
        args.push(format!("GROVE_BRANCH={}", env.branch));
        args.push("-e".to_string());
        args.push(format!("GROVE_TARGET={}", env.target));
        args.push("-e".to_string());
        args.push(format!("GROVE_WORKTREE={}", env.worktree));
        args.push("-e".to_string());
        args.push(format!("GROVE_PROJECT_NAME={}", env.project_name));
        args.push("-e".to_string());
        args.push(format!("GROVE_PROJECT={}", env.project_path));
    }

    let output = Command::new("tmux")
        .args(&args)
        .output()
        .map_err(|e| GroveError::session(format!("Session create failed: {}", e)))?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        // 如果 session 已存在，不算错误
        if stderr.contains("duplicate session") {
            Ok(())
        } else {
            Err(GroveError::session(format!(
                "Session create failed: {}",
                stderr.trim()
            )))
        }
    }
}

/// 检查 session 是否存在
pub fn session_exists(name: &str) -> bool {
    Command::new("tmux")
        .args(["has-session", "-t", name])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// 关闭 session
/// 执行: tmux kill-session -t {name}
pub fn kill_session(name: &str) -> Result<()> {
    let output = Command::new("tmux")
        .args(["kill-session", "-t", name])
        .output()
        .map_err(|e| GroveError::session(format!("Session close failed: {}", e)))?;

    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        // session 不存在也不算错误
        if stderr.contains("no server running") || stderr.contains("session not found") {
            Ok(())
        } else {
            Err(GroveError::session(format!(
                "Session close failed: {}",
                stderr.trim()
            )))
        }
    }
}
