//! Update checker module
//!
//! Checks for new versions of Grove and installs them through the channel
//! Grove came from (Homebrew, install.sh, cargo, the DMG app). A `Grove.app`
//! made by `grove app install` updates through the CLI it was made from
//! (`app.rs`).

pub mod app;

use chrono::{DateTime, Duration, Utc};
use semver::Version;
use std::env;
use std::path::{Path, PathBuf};

/// Homebrew: refresh only Grove's tap (a `brew update` refreshes every tap and
/// core, which is most of the wait), then upgrade with auto-update off.
const HOMEBREW_UPDATE_COMMAND: &str = "{ git -C \"$(brew --repository garrickz2/grove)\" pull --ff-only --quiet || brew update; } && HOMEBREW_NO_AUTO_UPDATE=1 brew upgrade garrickz2/grove/grove";

/// Installation method detected from executable path
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallMethod {
    /// Installed via `cargo install grove-rs`
    CargoInstall,
    /// Installed via GitHub Release (install.sh)
    GitHubRelease,
    /// Installed via Homebrew
    Homebrew,
    /// Running as a macOS .app bundle (DMG install)
    AppBundle,
    /// Unknown installation method
    Unknown,
}

impl InstallMethod {
    /// The name an app records for this method (`GroveOrigin`).
    pub fn key(&self) -> &'static str {
        match self {
            InstallMethod::CargoInstall => "cargo",
            InstallMethod::GitHubRelease => "script",
            InstallMethod::Homebrew => "homebrew",
            InstallMethod::AppBundle => "app",
            InstallMethod::Unknown => "unknown",
        }
    }

    pub fn from_key(key: &str) -> Self {
        match key {
            "cargo" => InstallMethod::CargoInstall,
            "script" => InstallMethod::GitHubRelease,
            "homebrew" => InstallMethod::Homebrew,
            "app" => InstallMethod::AppBundle,
            _ => InstallMethod::Unknown,
        }
    }

    /// Returns the update command for this installation method
    pub fn update_command(&self) -> &'static str {
        match self {
            InstallMethod::CargoInstall => {
                if cfg!(feature = "gui") {
                    "cargo install grove-rs --features gui"
                } else {
                    "cargo install grove-rs"
                }
            }
            InstallMethod::Homebrew => HOMEBREW_UPDATE_COMMAND,
            InstallMethod::GitHubRelease => {
                if cfg!(windows) {
                    "irm https://raw.githubusercontent.com/GarrickZ2/grove/master/install.ps1 | iex"
                } else {
                    if cfg!(all(target_os = "linux", feature = "gui")) {
                        "bash -o pipefail -c 'curl -fsSL https://raw.githubusercontent.com/GarrickZ2/grove/master/install.sh | GROVE_GUI=1 sh'"
                    } else {
                        "bash -o pipefail -c 'curl -fsSL https://raw.githubusercontent.com/GarrickZ2/grove/master/install.sh | sh'"
                    }
                }
            }
            // AppBundle updates are handled in-app via the web UI
            InstallMethod::AppBundle => "",
            InstallMethod::Unknown => "https://github.com/GarrickZ2/grove/releases",
        }
    }
}

/// Update information
#[derive(Debug, Clone)]
pub struct UpdateInfo {
    /// Current version (from Cargo.toml)
    pub current_version: String,
    /// Latest version from GitHub (None if check failed)
    pub latest_version: Option<String>,
    /// How the application was installed
    pub install_method: InstallMethod,
    /// When the check was performed
    pub check_time: Option<DateTime<Utc>>,
}

impl UpdateInfo {
    /// Check if an update is available
    pub fn has_update(&self) -> bool {
        let Some(latest) = &self.latest_version else {
            return false;
        };

        // Parse versions for comparison
        let current = Version::parse(self.current_version.trim_start_matches('v')).ok();
        let latest_ver = Version::parse(latest.trim_start_matches('v')).ok();

        match (current, latest_ver) {
            (Some(c), Some(l)) => l > c,
            _ => false,
        }
    }

    /// Get the update command based on installation method
    pub fn update_command(&self) -> &'static str {
        self.install_method.update_command()
    }
}

/// What an update replaces: the installed Grove, which for an app made by
/// `grove app install` is the CLI it was made from, not the app's own copy.
#[derive(Debug, Clone)]
pub struct UpdateTarget {
    pub method: InstallMethod,
    /// The binary the channel replaces.
    pub binary: PathBuf,
    /// The app made by `grove app install`, rebuilt after each update.
    pub app: Option<PathBuf>,
    /// This process runs from that app (reopen it after a restart).
    pub inside_app: bool,
}

pub fn update_target() -> UpdateTarget {
    let exe = env::current_exe().unwrap_or_default();
    if let Some(bundle) = app::current_bundle() {
        return match bundle.origin {
            Some(origin) => UpdateTarget {
                method: origin.method,
                binary: origin.binary,
                app: Some(bundle.path),
                inside_app: true,
            },
            // The DMG build updates itself.
            None => UpdateTarget {
                method: InstallMethod::AppBundle,
                binary: exe,
                app: None,
                inside_app: true,
            },
        };
    }
    let method = detect_install_method();
    let binary = app::stable_binary(method, &exe);
    UpdateTarget {
        // An app made from another channel's CLI updates with that CLI.
        app: app::find_installed()
            .map(|bundle| bundle.path)
            .filter(|app_path| app::made_from(app_path, &binary)),
        binary,
        method,
        inside_app: false,
    }
}

/// How the app offers an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateMode {
    /// Quit, update through the install channel, reopen (`spawn_restart_helper`).
    Restart,
    /// Download in the app, then restart (the DMG build; Windows).
    Download,
    /// Only show the command to run.
    Manual,
}

impl UpdateMode {
    pub fn key(&self) -> &'static str {
        match self {
            UpdateMode::Restart => "restart",
            UpdateMode::Download => "download",
            UpdateMode::Manual => "manual",
        }
    }
}

pub fn update_mode(target: &UpdateTarget) -> UpdateMode {
    match target.method {
        InstallMethod::Homebrew if cfg!(unix) => UpdateMode::Restart,
        InstallMethod::GitHubRelease if dir_writable(&target.binary) => {
            if cfg!(windows) {
                UpdateMode::Download
            } else {
                UpdateMode::Restart
            }
        }
        InstallMethod::AppBundle => UpdateMode::Download,
        _ => UpdateMode::Manual,
    }
}

/// Whether the folder holding `file` takes new files from this process.
fn dir_writable(file: &Path) -> bool {
    let Some(parent) = file.parent() else {
        return false;
    };

    // Try to create a temporary file in the executable's directory to verify write access.
    // This is the most cross-platform, deterministic and reliable check.
    let temp_file = parent.join(format!(".grove_write_test_{}", uuid::Uuid::new_v4()));
    match std::fs::File::create(&temp_file) {
        Ok(_) => {
            let _ = std::fs::remove_file(temp_file);
            true
        }
        Err(_) => false,
    }
}

/// Detect how Grove was installed based on executable path
pub fn detect_install_method() -> InstallMethod {
    use crate::platform::CanonicalPath;

    let Ok(exe_path) = env::current_exe() else {
        return InstallMethod::Unknown;
    };
    // macOS reports the path Grove was started by, so Intel Homebrew's
    // /usr/local/bin/grove (a link into /usr/local/Cellar) needs resolving.
    let resolved = exe_path.canonical().ok();
    classify_install_path(&exe_path, resolved.as_deref())
}

/// The install method for an executable at `exe`, which resolves to
/// `resolved` once links are followed.
fn classify_install_path(exe: &Path, resolved: Option<&Path>) -> InstallMethod {
    let path_str = exe.to_string_lossy();

    // Check for macOS .app bundle (highest priority on macOS)
    if path_str.contains(".app/Contents/MacOS/") {
        return InstallMethod::AppBundle;
    }

    // Check for Homebrew (macOS, Linuxbrew)
    let homebrew = |path: &str| path.contains("/homebrew/") || path.contains("/Cellar/");
    if homebrew(&path_str) || resolved.is_some_and(|path| homebrew(&path.to_string_lossy())) {
        return InstallMethod::Homebrew;
    }

    // Check for cargo install (~/.cargo/bin/)
    if path_str.contains("/.cargo/bin/") || path_str.contains("\\.cargo\\bin\\") {
        return InstallMethod::CargoInstall;
    }

    // Check for install.sh/install.ps1 location (user-local or system-wide)
    if path_str.starts_with("/usr/local/bin/")
        || path_str.contains("/.local/bin/")
        || path_str.contains("Programs/Grove")
        || path_str.contains("Programs\\Grove")
    {
        return InstallMethod::GitHubRelease;
    }

    InstallMethod::Unknown
}

/// GitHub Release API response (minimal fields)
#[derive(serde::Deserialize)]
struct GitHubRelease {
    tag_name: String,
}

/// Check for the latest version from GitHub
///
/// Returns None if the check fails (network error, timeout, etc.)
pub fn fetch_latest_version(method: InstallMethod) -> Option<String> {
    if method == InstallMethod::Homebrew {
        // What `brew upgrade` can install, which lags the release until the
        // release job has pushed the formula.
        return fetch_tap_version();
    }
    fetch_release_version()
}

fn fetch_tap_version() -> Option<String> {
    const FORMULA_URL: &str =
        "https://api.github.com/repos/GarrickZ2/homebrew-grove/contents/Formula/grove.rb";
    let formula = ureq::get(FORMULA_URL)
        .set("User-Agent", "grove-rs")
        .set("Accept", "application/vnd.github.raw")
        .timeout(std::time::Duration::from_secs(3))
        .call()
        .ok()?
        .into_string()
        .ok()?;
    parse_formula_version(&formula)
}

fn parse_formula_version(formula: &str) -> Option<String> {
    formula.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("version \"")?;
        let version = rest.split('"').next()?;
        Version::parse(version).ok()?;
        Some(version.to_string())
    })
}

fn fetch_release_version() -> Option<String> {
    const GITHUB_API_URL: &str = "https://api.github.com/repos/GarrickZ2/grove/releases/latest";
    const TIMEOUT_SECS: u64 = 3;

    let response = ureq::get(GITHUB_API_URL)
        .set("User-Agent", "grove-rs")
        .set("Accept", "application/vnd.github.v3+json")
        .timeout(std::time::Duration::from_secs(TIMEOUT_SECS))
        .call()
        .ok()?;

    let release: GitHubRelease = response.into_json().ok()?;
    Some(release.tag_name)
}

/// Check if we should perform an update check (based on cache)
pub fn should_check(last_check: Option<&str>) -> bool {
    const CHECK_INTERVAL_HOURS: i64 = 6;

    let Some(last_check_str) = last_check else {
        return true; // Never checked before
    };

    let Ok(last_check_time) = DateTime::parse_from_rfc3339(last_check_str) else {
        return true; // Invalid timestamp, check anyway
    };

    let elapsed = Utc::now().signed_duration_since(last_check_time.with_timezone(&Utc));
    elapsed > Duration::hours(CHECK_INTERVAL_HOURS)
}

/// Perform a full update check
///
/// This function:
/// 1. Checks if we should perform a check (based on cache)
/// 2. Fetches the latest version from GitHub
/// 3. Returns UpdateInfo with results
pub fn check_for_updates(
    cached_version: Option<&str>,
    last_check: Option<&str>,
    cached_channel: Option<&str>,
) -> UpdateInfo {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let install_method = update_target().method;

    // If we shouldn't check (within cache period), use cached version — as
    // long as it was read from the channel this Grove updates through.
    if !should_check(last_check) && cached_channel == Some(install_method.key()) {
        return UpdateInfo {
            current_version,
            latest_version: cached_version.map(String::from),
            install_method,
            check_time: last_check
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc)),
        };
    }

    // Perform the actual check
    let latest_version = fetch_latest_version(install_method);
    let check_time = Some(Utc::now());

    UpdateInfo {
        current_version,
        latest_version,
        install_method,
        check_time,
    }
}

/// Ignore the startup cache and install a newer release using the detected
/// installation method, then rebuild the app made by `grove app install`.
/// This is the explicit `grove upgrade` path.
pub fn upgrade() -> Result<(), String> {
    upgrade_target(&update_target())
}

pub fn upgrade_target(target: &UpdateTarget) -> Result<(), String> {
    let result = upgrade_channel(target);
    if result.is_ok() {
        clear_failure();
    }
    // The CLI may be newer than the app even when it needed no update.
    let synced = match app_to_sync(target) {
        Some(app_path) => app::sync_from(&target.binary, app_path)
            .map_err(|error| format!("could not update {}: {error}", app_path.display())),
        None => Ok(()),
    };
    combine_results(result, synced)
}

/// The app to rebuild after updating `target`: only one made from
/// `target.binary`.
fn app_to_sync(target: &UpdateTarget) -> Option<&Path> {
    if target.method == InstallMethod::AppBundle {
        return None;
    }
    let app_path = target.app.as_deref()?;
    app::made_from(app_path, &target.binary).then_some(app_path)
}

/// Report both the update and the app rebuild; neither hides the other.
fn combine_results(update: Result<(), String>, app: Result<(), String>) -> Result<(), String> {
    match (update, app) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(error), Ok(())) => Err(error),
        (Ok(()), Err(app_error)) => Err(format!("Grove was updated, but {app_error}")),
        (Err(error), Err(app_error)) => Err(format!("{error}; also {app_error}")),
    }
}

fn upgrade_channel(target: &UpdateTarget) -> Result<(), String> {
    let latest = fetch_latest_version(target.method).ok_or("could not check the latest version")?;
    let latest_version = Version::parse(latest.trim_start_matches('v'))
        .map_err(|error| format!("invalid latest release version {latest}: {error}"))?;

    let saved = crate::storage::config::edit_config().and_then(|mut config| {
        config.update.latest_version = Some(latest.to_string());
        config.update.last_check = Some(Utc::now().to_rfc3339());
        config.update.channel = Some(target.method.key().to_string());
        config.save()
    });
    if let Err(error) = saved {
        eprintln!("Could not save update check: {error}");
    }

    // The installed CLI, which can be ahead of this process (an app not yet
    // rebuilt, the restart helper's copy).
    let installed = app::binary_version(&target.binary).unwrap_or_else(|| {
        Version::parse(env!("CARGO_PKG_VERSION")).expect("package version is semver")
    });
    if installed >= latest_version {
        println!("Grove {installed} is already up to date.");
        return Ok(());
    }

    let command = match target.method {
        InstallMethod::AppBundle => {
            return Err("macOS app bundles must be updated from the Grove app".to_string());
        }
        InstallMethod::Unknown => {
            return Err("unknown installation method; update Grove manually".to_string());
        }
        method => method.update_command(),
    };

    println!("Upgrading Grove {installed} → {latest}");
    println!("Executing: {command}");
    execute_and_verify_update(command, target.method, &latest, &target.binary)?;
    println!("Update completed. Restart Grove to use the new version.");
    Ok(())
}

fn verify_homebrew_version(latest: &str) -> Result<(), String> {
    let output = std::process::Command::new("brew")
        .args(["list", "--versions", "garrickz2/grove/grove"])
        .output()
        .map_err(|error| format!("could not verify Homebrew installation: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "could not verify Homebrew installation: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let installed = String::from_utf8_lossy(&output.stdout);
    let version = installed
        .split_whitespace()
        .skip(1)
        .filter_map(|version| Version::parse(version).ok())
        .max()
        .ok_or("could not read the installed Homebrew version")?;
    let latest_version = Version::parse(latest.trim_start_matches('v'))
        .map_err(|error| format!("invalid latest release version {latest}: {error}"))?;
    if version < latest_version {
        return Err(format!(
            "Homebrew has Grove {version}, but GitHub has {latest}; the tap formula may not be published yet"
        ));
    }
    Ok(())
}

fn verify_installed_version(exe: &std::path::Path, latest: &str) -> Result<(), String> {
    let output = std::process::Command::new(exe)
        .arg("--version")
        .output()
        .map_err(|error| format!("could not verify installed Grove: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "installed Grove did not report its version: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let reported = String::from_utf8_lossy(&output.stdout);
    let installed = reported
        .split_whitespace()
        .last()
        .and_then(|value| Version::parse(value.trim_start_matches('v')).ok())
        .ok_or_else(|| {
            format!(
                "could not parse installed Grove version: {}",
                reported.trim()
            )
        })?;
    let expected = Version::parse(latest.trim_start_matches('v'))
        .map_err(|error| format!("invalid latest release version {latest}: {error}"))?;
    if installed < expected {
        return Err(format!(
            "Grove is still {installed}, but the latest release is {expected}"
        ));
    }
    Ok(())
}

fn verify_update_result(
    method: InstallMethod,
    latest: &str,
    exe: &std::path::Path,
) -> Result<(), String> {
    if method == InstallMethod::Homebrew {
        verify_homebrew_version(latest)
    } else {
        verify_installed_version(exe, latest)
    }
}

fn execute_and_verify_update(
    command: &str,
    method: InstallMethod,
    latest: &str,
    exe: &Path,
) -> Result<(), String> {
    execute_update_command(command, &update_env(method, exe))?;
    verify_update_result(method, latest, exe)
}

/// Environment for the update command. install.sh picks its own folder
/// (~/.local/bin when it is on PATH, else /usr/local/bin), which need not be
/// where this Grove lives: name the folder of the binary being replaced, or
/// a second copy lands elsewhere and the old one stays.
fn update_env(method: InstallMethod, binary: &Path) -> Vec<(&'static str, std::ffi::OsString)> {
    if method != InstallMethod::GitHubRelease || cfg!(windows) {
        return Vec::new();
    }
    match binary.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => {
            vec![("INSTALL_DIR", dir.as_os_str().to_owned())]
        }
        _ => Vec::new(),
    }
}

fn execute_update_command(
    command: &str,
    env: &[(&'static str, std::ffi::OsString)],
) -> Result<(), String> {
    use std::process::Command;

    let mut process = if cfg!(windows) {
        let mut process = Command::new("powershell");
        process.args(["-Command", command]);
        process
    } else {
        let mut process = Command::new("sh");
        process.args(["-c", command]);
        process
    };
    let status = process
        .envs(env.iter().map(|(key, value)| (key, value)))
        .status()
        .map_err(|error| format!("could not execute update command: {error}"))?;

    if status.success() {
        Ok(())
    } else {
        Err(format!("update command exited with status {status}"))
    }
}

/// Prompt the user in the CLI to update if a new version is available.
/// If they choose to update, execute the installation command and exit.
/// Otherwise, continue starting the application.
pub fn prompt_and_execute_update(update_info: &UpdateInfo) {
    use std::io::{self, IsTerminal, Write};

    // Check if stdin is a terminal to avoid hanging in non-interactive/AppBundle environments
    if !io::stdin().is_terminal() {
        return;
    }

    let Some(latest) = &update_info.latest_version else {
        return;
    };

    let command_str = update_info.update_command();
    if command_str.is_empty() {
        return; // AppBundle updates are handled in-app via the web UI/Tauri
    }

    println!("\nA new version is available: {}", latest);
    println!(
        "It is recommended to update. The update command is:\n  {}",
        command_str
    );
    print!("Would you like to auto-update now? [y/N]: ");
    let _ = io::stdout().flush();

    let mut input = String::new();
    if io::stdin().read_line(&mut input).is_ok() {
        let trimmed = input.trim().to_lowercase();
        if trimmed == "y" || trimmed == "yes" {
            println!("Executing update command: {}\n", command_str);

            // Capture the path before the installer replaces the running
            // executable: on Linux, current_exe() can then point at the
            // unlinked old inode.
            let target = update_target();
            match execute_and_verify_update(
                command_str,
                update_info.install_method,
                latest,
                &target.binary,
            ) {
                Ok(()) => {
                    if let Some(app_path) = app_to_sync(&target) {
                        if let Err(error) = app::sync_from(&target.binary, app_path) {
                            eprintln!("Could not update Grove.app: {error}");
                        }
                    }
                    println!("\nUpdate completed! Please restart Grove.");
                    std::process::exit(0);
                }
                Err(error) => {
                    eprintln!("\nUpdate failed: {error}");
                    print!("Press Enter to continue starting Grove...");
                    let _ = io::stdout().flush();
                    let mut dummy = String::new();
                    let _ = io::stdin().read_line(&mut dummy);
                }
            }
        }
    }
}

// ── Restart to update ────────────────────────────────────────────────────────

fn failure_path() -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join(".grove").join("update-failed.txt"))
}

/// Why the last restart-to-update failed, until an update succeeds.
/// Why the last update from this version failed. A failure recorded by
/// another version (Grove was updated since, in a terminal say) is stale.
pub fn last_failure() -> Option<String> {
    let text = std::fs::read_to_string(failure_path()?).ok()?;
    let (version, error) = text.split_once('\n')?;
    if version.trim() != env!("CARGO_PKG_VERSION") {
        return None;
    }
    let error = error.trim();
    (!error.is_empty()).then(|| error.to_string())
}

fn record_failure(error: &str) {
    if let Some(path) = failure_path() {
        let _ = std::fs::write(path, format!("{}\n{error}", env!("CARGO_PKG_VERSION")));
    }
}

fn clear_failure() {
    if let Some(path) = failure_path() {
        let _ = std::fs::remove_file(path);
    }
}

/// How the running mode is started again, as resolved at startup: a plain
/// `grove` (the launcher, or a replay of the last mode) has no arguments of
/// its own to repeat.
static RELAUNCH_ARGS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

pub fn set_relaunch_args(args: Vec<String>) {
    *RELAUNCH_ARGS.lock().unwrap_or_else(|e| e.into_inner()) = args;
}

/// The server asked for port `requested` and got `actual` (the next free
/// one): restart on the port the open pages use.
pub fn bound_port(requested: u16, actual: u16) {
    if requested == actual {
        return;
    }
    let mut args = RELAUNCH_ARGS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(i) = args.iter().position(|a| a == "--port") {
        if args.get(i + 1) == Some(&requested.to_string()) {
            args[i + 1] = actual.to_string();
        }
    }
}

#[cfg(unix)]
fn relaunch_args() -> Vec<String> {
    let args = RELAUNCH_ARGS.lock().unwrap_or_else(|e| e.into_inner());
    if args.is_empty() {
        env::args().skip(1).collect()
    } else {
        args.clone()
    }
}

/// Start the helper that waits for this process to exit, updates Grove through
/// its channel, rebuilds the app and reopens Grove. The caller exits next.
///
/// The helper runs from a copy of this binary: the channel may replace the
/// file this process was started from.
#[cfg(unix)]
pub fn spawn_restart_helper() -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let target = update_target();
    let exe = env::current_exe().map_err(|e| format!("could not locate Grove: {e}"))?;
    let grove_dir = dirs::home_dir()
        .ok_or("could not find the home folder")?
        .join(".grove");
    let scratch = grove_dir.join("tmp");
    std::fs::create_dir_all(&scratch).map_err(|e| format!("could not prepare the update: {e}"))?;
    let helper = scratch.join(format!("grove-update-helper-{}", std::process::id()));
    std::fs::copy(&exe, &helper).map_err(|e| format!("could not prepare the update: {e}"))?;
    let _ = std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755));

    let log = std::fs::File::create(grove_dir.join("update.log"))
        .map_err(|e| format!("could not open the update log: {e}"))?;
    let log_err = log
        .try_clone()
        .map_err(|e| format!("could not open the update log: {e}"))?;

    let mut command = std::process::Command::new(&helper);
    command
        .arg("__update-helper")
        .args(["--pid", &std::process::id().to_string()])
        .args(["--method", target.method.key()])
        .arg("--binary")
        .arg(&target.binary);
    if let Some(app) = &target.app {
        command.arg("--app").arg(app);
    }
    if target.inside_app {
        command.arg("--reopen-app");
    }
    // Start again the way this process was started (the app gets them too).
    command.arg("--").args(relaunch_args());
    command
        .stdin(std::process::Stdio::null())
        .stdout(log)
        .stderr(log_err);
    crate::platform::detach_from_terminal(&mut command);
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("could not start the update: {e}"))
}

#[cfg(not(unix))]
pub fn spawn_restart_helper() -> Result<(), String> {
    Err("restart to update is not available on this platform".into())
}

/// What `grove __update-helper` was given.
pub struct HelperArgs {
    pub pid: u32,
    pub target: UpdateTarget,
    /// The command line to start Grove with again, when not reopening the app.
    pub relaunch: Vec<String>,
}

/// `grove __update-helper`: wait for Grove to quit, update it, reopen it. A
/// failed update still reopens the old Grove, which shows why.
pub fn run_helper(args: HelperArgs) -> i32 {
    wait_for_exit(args.pid, std::time::Duration::from_secs(60));
    println!(
        "[{}] updating Grove ({})",
        Utc::now().to_rfc3339(),
        args.target.method.key()
    );

    let outcome = upgrade_target(&args.target);
    if let Err(error) = &outcome {
        eprintln!("Update failed: {error}");
        record_failure(error);
    }

    let reopened = match (&args.target.app, args.target.inside_app) {
        (Some(app_path), true) => app::open(app_path, &args.relaunch),
        _ if !args.relaunch.is_empty() => {
            let mut command = std::process::Command::new(&args.target.binary);
            command
                .args(&args.relaunch)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            crate::platform::detach_from_terminal(&mut command);
            command.spawn().map(|_| ()).map_err(|e| e.to_string())
        }
        _ => Ok(()),
    };
    if let Err(error) = reopened {
        eprintln!("Could not reopen Grove: {error}");
    }

    // This is a throwaway copy (see `spawn_restart_helper`).
    if let Ok(exe) = env::current_exe() {
        if exe
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with("grove-update-helper-"))
        {
            let _ = std::fs::remove_file(exe);
        }
    }
    i32::from(outcome.is_err())
}

fn wait_for_exit(pid: u32, limit: std::time::Duration) {
    let started = std::time::Instant::now();
    while process_alive(pid) && started.elapsed() < limit {
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
}

#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(not(unix))]
fn process_alive(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_version_comparison() {
        let info = UpdateInfo {
            current_version: "0.1.2".to_string(),
            latest_version: Some("0.1.3".to_string()),
            install_method: InstallMethod::Unknown,
            check_time: None,
        };
        assert!(info.has_update());

        let info = UpdateInfo {
            current_version: "0.1.2".to_string(),
            latest_version: Some("0.1.2".to_string()),
            install_method: InstallMethod::Unknown,
            check_time: None,
        };
        assert!(!info.has_update());

        let info = UpdateInfo {
            current_version: "0.1.2".to_string(),
            latest_version: Some("v0.1.3".to_string()), // with 'v' prefix
            install_method: InstallMethod::Unknown,
            check_time: None,
        };
        assert!(info.has_update());
    }

    #[test]
    fn formula_version_is_read() {
        let formula =
            "class Grove < Formula\n  desc \"x\"\n  version \"0.16.7\"\n  license \"MIT\"\n";
        assert_eq!(parse_formula_version(formula).as_deref(), Some("0.16.7"));
        assert_eq!(parse_formula_version("class Grove < Formula\nend\n"), None);
    }

    #[test]
    fn install_script_replaces_the_binary_where_it_is() {
        let env = update_env(
            InstallMethod::GitHubRelease,
            Path::new("/usr/local/bin/grove"),
        );
        if cfg!(windows) {
            assert!(env.is_empty());
        } else {
            assert_eq!(
                env,
                vec![("INSTALL_DIR", std::ffi::OsString::from("/usr/local/bin"))]
            );
        }
        assert!(update_env(
            InstallMethod::Homebrew,
            Path::new("/opt/homebrew/bin/grove")
        )
        .is_empty());
        assert!(update_env(InstallMethod::GitHubRelease, Path::new("grove")).is_empty());
    }

    #[test]
    fn install_method_follows_links_into_the_cellar() {
        let intel = Path::new("/usr/local/bin/grove");
        assert_eq!(
            classify_install_path(
                intel,
                Some(Path::new("/usr/local/Cellar/grove/0.16.7/bin/grove"))
            ),
            InstallMethod::Homebrew
        );
        // Not a link: install.sh put it there.
        assert_eq!(
            classify_install_path(intel, Some(intel)),
            InstallMethod::GitHubRelease
        );
        assert_eq!(
            classify_install_path(Path::new("/opt/homebrew/bin/grove"), None),
            InstallMethod::Homebrew
        );
        assert_eq!(
            classify_install_path(
                Path::new("/Applications/Grove.app/Contents/MacOS/grove"),
                None
            ),
            InstallMethod::AppBundle
        );
        assert_eq!(
            classify_install_path(Path::new("/home/me/.cargo/bin/grove"), None),
            InstallMethod::CargoInstall
        );
        // The binary to replace stays the stable linked path.
        assert_eq!(
            app::stable_binary(InstallMethod::Homebrew, intel),
            intel.to_path_buf()
        );
    }

    #[test]
    fn app_rebuild_failure_does_not_hide_the_update_result() {
        assert_eq!(combine_results(Ok(()), Ok(())), Ok(()));
        assert_eq!(
            combine_results(Err("no network".into()), Ok(())),
            Err("no network".into())
        );
        assert_eq!(
            combine_results(Ok(()), Err("could not update Grove.app: x".into())),
            Err("Grove was updated, but could not update Grove.app: x".into())
        );
        assert_eq!(
            combine_results(
                Err("no network".into()),
                Err("could not update Grove.app: x".into())
            ),
            Err("no network; also could not update Grove.app: x".into())
        );
    }

    #[test]
    fn install_method_keys_round_trip() {
        for method in [
            InstallMethod::CargoInstall,
            InstallMethod::GitHubRelease,
            InstallMethod::Homebrew,
            InstallMethod::AppBundle,
            InstallMethod::Unknown,
        ] {
            assert_eq!(InstallMethod::from_key(method.key()), method);
        }
    }

    #[test]
    fn test_update_commands() {
        assert_eq!(
            InstallMethod::CargoInstall.update_command(),
            if cfg!(feature = "gui") {
                "cargo install grove-rs --features gui"
            } else {
                "cargo install grove-rs"
            }
        );
        assert!(InstallMethod::GitHubRelease
            .update_command()
            .contains(if cfg!(windows) {
                "install.ps1"
            } else {
                "install.sh"
            }));
        assert!(InstallMethod::Homebrew
            .update_command()
            .ends_with("brew upgrade garrickz2/grove/grove"));
        assert_eq!(InstallMethod::AppBundle.update_command(), "");
    }
}
