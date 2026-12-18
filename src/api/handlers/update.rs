//! Update check API handler

use axum::{Extension, Json};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::io::{Read, Write};
use std::sync::Mutex;

use crate::api::device_auth::RequestAuth;
use crate::storage::config::{edit_config, load_config};
use crate::update::{check_for_updates, UpdateInfo as InternalUpdateInfo};

#[derive(Serialize)]
pub struct UpdateCheckResponse {
    /// Current version
    pub current_version: String,
    /// Latest available version (None if check failed)
    pub latest_version: Option<String>,
    /// Whether an update is available
    pub has_update: bool,
    /// Installation method
    pub install_method: String,
    /// Update command to run
    pub update_command: String,
    /// When the check was performed (RFC 3339 format)
    pub check_time: Option<String>,
    /// Whether this client can be automatically updated in-app
    pub can_auto_update: bool,
    /// How the app offers the update: `restart` (quit, update through the
    /// install channel, reopen), `download` (download in-app, then restart) or
    /// `manual` (show `update_command`).
    pub update_mode: String,
    /// Why the last restart-to-update failed, if it did.
    pub last_update_error: Option<String>,
    /// The asking window is on another device (`grove remote`): it may not
    /// update or restart this machine's Grove.
    pub remote_client: bool,
}

/// Whether a request comes from another device. Only `grove remote` takes
/// requests from beyond this machine; they carry a device sign-in, and the
/// server marks itself as serving others.
fn is_remote_client(identity: Option<&RequestAuth>) -> bool {
    crate::hooks::os_render_disabled() || identity.is_some_and(|auth| auth.id().is_some())
}

const REMOTE_REFUSED: &str =
    "Grove can only be updated from the machine it runs on (`grove upgrade` there)";

impl From<InternalUpdateInfo> for UpdateCheckResponse {
    fn from(info: InternalUpdateInfo) -> Self {
        use crate::update::UpdateMode;
        let mode = crate::update::update_mode(&crate::update::update_target());

        Self {
            current_version: info.current_version.clone(),
            latest_version: info.latest_version.clone(),
            has_update: info.has_update(),
            install_method: format!("{:?}", info.install_method),
            update_command: info.update_command().to_string(),
            check_time: info
                .check_time
                .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
            can_auto_update: mode != UpdateMode::Manual,
            update_mode: mode.key().to_string(),
            last_update_error: crate::update::last_failure(),
            remote_client: false,
        }
    }
}

/// GET /api/v1/update-check
///
/// Check for available updates.
/// - Uses 24-hour cache to avoid frequent API calls
/// - Returns current version, latest version, and update instructions
pub async fn check_update(identity: Option<Extension<RequestAuth>>) -> Json<UpdateCheckResponse> {
    let remote_client = is_remote_client(identity.as_ref().map(|Extension(auth)| auth));
    // Read cached update info from config
    let config = load_config();
    let cached_version = config.update.latest_version.as_deref();
    let last_check = config.update.last_check.as_deref();

    // Perform update check (with caching)
    let update_info =
        check_for_updates(cached_version, last_check, config.update.channel.as_deref());

    // Update config cache if we performed a fresh check
    if let (Some(latest), Some(check_time)) = (&update_info.latest_version, &update_info.check_time)
    {
        let _ = edit_config().and_then(|mut config| {
            config.update.latest_version = Some(latest.clone());
            config.update.channel = Some(update_info.install_method.key().to_string());
            config.update.last_check =
                Some(check_time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
            config.save()
        });
    }

    let mut response: UpdateCheckResponse = update_info.into();
    response.remote_client = remote_client;
    if remote_client {
        response.can_auto_update = false;
    }
    Json(response)
}

// ── In-app update (AppBundle mode only) ──────────────────────────────────────

/// Download/install stage for in-app updates
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AppUpdateStage {
    Idle,
    Downloading,
    Ready,
    Installing,
    Error,
}

/// Global progress state for in-app downloads
#[derive(Debug, Clone, Serialize)]
pub struct AppUpdateProgress {
    pub stage: AppUpdateStage,
    pub downloaded: u64,
    pub total: u64,
    pub version: Option<String>,
    pub error: Option<String>,
}

impl Default for AppUpdateProgress {
    fn default() -> Self {
        Self {
            stage: AppUpdateStage::Idle,
            downloaded: 0,
            total: 0,
            version: None,
            error: None,
        }
    }
}

static UPDATE_PROGRESS: Lazy<Mutex<AppUpdateProgress>> =
    Lazy::new(|| Mutex::new(AppUpdateProgress::default()));

#[cfg(feature = "gui")]
static TAURI_UPDATE: Lazy<Mutex<Option<tauri_plugin_updater::Update>>> =
    Lazy::new(|| Mutex::new(None));

#[cfg(feature = "gui")]
static TAURI_UPDATE_BYTES: Lazy<Mutex<Option<Vec<u8>>>> = Lazy::new(|| Mutex::new(None));

/// GitHub Release asset entry
#[derive(serde::Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

/// GitHub Release API response (with assets)
#[derive(serde::Deserialize)]
struct GitHubReleaseWithAssets {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

fn update_archive_path() -> std::path::PathBuf {
    let extension = if cfg!(windows) { "zip" } else { "tar.gz" };
    std::env::temp_dir().join(format!("grove-update-{}.{}", std::process::id(), extension))
}

fn release_target(os: &str, arch: &str) -> Option<(&'static str, &'static str)> {
    match (os, arch) {
        ("windows", "x86_64") => Some(("x86_64-pc-windows-msvc", ".zip")),
        ("windows", "aarch64") => Some(("aarch64-pc-windows-msvc", ".zip")),
        ("macos", "x86_64") => Some(("x86_64-apple-darwin", ".tar.gz")),
        ("macos", "aarch64") => Some(("aarch64-apple-darwin", ".tar.gz")),
        _ => None,
    }
}

#[cfg(windows)]
fn ps_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(windows)]
fn prepare_windows_update(exe: &std::path::Path) -> Result<(), String> {
    let archive = std::fs::File::open(update_archive_path())
        .map_err(|e| format!("Cannot open update archive: {e}"))?;
    let mut zip =
        zip::ZipArchive::new(archive).map_err(|e| format!("Invalid update archive: {e}"))?;
    let mut binary = zip
        .by_name("grove.exe")
        .map_err(|e| format!("grove.exe missing from update archive: {e}"))?;
    let staged = std::env::temp_dir().join(format!("grove-update-{}.exe", std::process::id()));
    let mut output =
        std::fs::File::create(&staged).map_err(|e| format!("Cannot stage update: {e}"))?;
    std::io::copy(&mut binary, &mut output).map_err(|e| format!("Cannot extract update: {e}"))?;
    output
        .sync_all()
        .map_err(|e| format!("Cannot save update: {e}"))?;

    let script_path =
        std::env::temp_dir().join(format!("grove-updater-{}.ps1", std::process::id()));
    let args = std::env::args()
        .skip(1)
        .map(|arg| ps_literal(&format!("\"{}\"", arg.replace('"', "\\\""))))
        .collect::<Vec<_>>()
        .join(", ");
    // A desktop-app daemon has no terminal to come back to.
    let window = if std::env::var_os("GROVE_GUI_DAEMON").is_some() {
        " -WindowStyle Hidden"
    } else {
        ""
    };
    let restart = if args.is_empty() {
        format!("Start-Process -FilePath $target{window}")
    } else {
        format!("Start-Process -FilePath $target{window} -ArgumentList @({args})")
    };
    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
         Wait-Process -Id {} -ErrorAction SilentlyContinue\n\
         $source = {}\n\
         $target = {}\n\
         for ($i = 0; $i -lt 30; $i++) {{\n\
           try {{ Copy-Item -LiteralPath $source -Destination $target -Force -ErrorAction Stop; break }}\n\
           catch {{ if ($i -eq 29) {{ throw }}; Start-Sleep -Seconds 1 }}\n\
         }}\n\
         {}\n\
         Remove-Item -LiteralPath $source, {} -Force -ErrorAction SilentlyContinue\n\
         Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\n",
        std::process::id(),
        ps_literal(&staged.to_string_lossy()),
        ps_literal(&exe.to_string_lossy()),
        restart,
        ps_literal(&update_archive_path().to_string_lossy()),
    );
    std::fs::write(&script_path, script).map_err(|e| format!("Cannot write updater: {e}"))?;
    let mut updater = std::process::Command::new("powershell.exe");
    updater
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script_path);
    // It has to outlive this process and whatever terminal started it.
    crate::platform::detach_from_terminal(&mut updater);
    updater
        .spawn()
        .map_err(|e| format!("Cannot start updater: {e}"))?;
    Ok(())
}

/// Download the update binary in a blocking thread, tracking progress.
/// Returns the version tag on success.
fn fetch_and_download_update() -> Result<String, String> {
    const GITHUB_API_URL: &str = "https://api.github.com/repos/GarrickZ2/grove/releases/latest";

    let response = ureq::get(GITHUB_API_URL)
        .set("User-Agent", "grove-rs")
        .set("Accept", "application/vnd.github.v3+json")
        .timeout(std::time::Duration::from_secs(10))
        .call()
        .map_err(|e| format!("Failed to fetch release info: {e}"))?;

    let release: GitHubReleaseWithAssets = response
        .into_json()
        .map_err(|e| format!("Failed to parse release info: {e}"))?;

    let (target, extension) = release_target(std::env::consts::OS, std::env::consts::ARCH)
        .ok_or_else(|| {
            format!(
                "Unsupported platform: {}/{}",
                std::env::consts::OS,
                std::env::consts::ARCH
            )
        })?;

    let asset = release
        .assets
        .iter()
        .find(|a| a.name.contains(target) && a.name.ends_with(extension))
        .ok_or_else(|| format!("No asset found for target: {target}"))?;

    let download_url = asset.browser_download_url.clone();
    let version = release.tag_name.clone();

    // Seed version into progress before download starts
    {
        let mut prog = UPDATE_PROGRESS.lock().unwrap();
        prog.version = Some(version.clone());
    }

    let dl_response = ureq::get(&download_url)
        .set("User-Agent", "grove-rs")
        .call()
        .map_err(|e| format!("Failed to start download: {e}"))?;

    let total = dl_response
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);

    {
        let mut prog = UPDATE_PROGRESS.lock().unwrap();
        prog.total = total;
    }

    let mut reader = dl_response.into_reader();
    let mut file = std::fs::File::create(update_archive_path())
        .map_err(|e| format!("Failed to create temp file: {e}"))?;

    let mut buf = [0u8; 16384];
    let mut downloaded = 0u64;

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Download error: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("Write error: {e}"))?;
        downloaded += n as u64;
        UPDATE_PROGRESS.lock().unwrap().downloaded = downloaded;
    }

    Ok(version)
}

/// Quit Grove (the window too, when there is one) so the restart helper can
/// take over.
fn quit_for_update() {
    tokio::spawn(async {
        // Let the HTTP response reach the client first.
        tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
        #[cfg(feature = "gui")]
        if let Some(app) = crate::cli::gui::TAURI_APP.get() {
            app.exit(0);
            return;
        }
        std::process::exit(0);
    });
}

/// Set once a restart helper is spawned; Grove is about to quit.
static RESTARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// POST /api/v1/app-update/start
///
/// `restart` mode: quit, update through the install channel and reopen (the
/// response comes back with `restarting: true` just before Grove quits).
/// Otherwise begin downloading the latest Grove release in the background.
pub async fn start_app_update(identity: Option<Extension<RequestAuth>>) -> Json<serde_json::Value> {
    if is_remote_client(identity.as_ref().map(|Extension(auth)| auth)) {
        return Json(serde_json::json!({"ok": false, "error": REMOTE_REFUSED}));
    }
    let target = crate::update::update_target();
    if crate::update::update_mode(&target) == crate::update::UpdateMode::Restart {
        // One helper only: a second click (or another window) while Grove is
        // already quitting to update gets the same answer.
        if RESTARTING.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return Json(serde_json::json!({"ok": true, "restarting": true}));
        }
        return match crate::update::spawn_restart_helper() {
            Ok(()) => {
                quit_for_update();
                Json(serde_json::json!({"ok": true, "restarting": true}))
            }
            Err(error) => {
                RESTARTING.store(false, std::sync::atomic::Ordering::SeqCst);
                Json(serde_json::json!({"ok": false, "error": error}))
            }
        };
    }

    // Reject if already downloading
    {
        let prog = UPDATE_PROGRESS.lock().unwrap();
        if prog.stage == AppUpdateStage::Downloading {
            return Json(serde_json::json!({"ok": false, "error": "Download already in progress"}));
        }
    }

    // Reset progress and mark as downloading
    *UPDATE_PROGRESS.lock().unwrap() = AppUpdateProgress {
        stage: AppUpdateStage::Downloading,
        ..Default::default()
    };

    // 1. Try GUI mode / AppBundle using Tauri updater first
    #[cfg(feature = "gui")]
    {
        if let Some(app) = crate::cli::gui::TAURI_APP.get() {
            let app_clone = app.clone();
            tokio::task::spawn(async move {
                use tauri_plugin_updater::UpdaterExt;
                match app_clone.updater() {
                    Ok(updater) => match updater.check().await {
                        Ok(Some(update)) => {
                            let version = update.version.clone();
                            {
                                let mut prog = UPDATE_PROGRESS.lock().unwrap();
                                prog.version = Some(version);
                            }
                            *TAURI_UPDATE.lock().unwrap() = Some(update.clone());

                            let mut downloaded = 0;
                            let on_chunk = move |chunk_len: usize, total: Option<u64>| {
                                downloaded += chunk_len;
                                let mut prog = UPDATE_PROGRESS.lock().unwrap();
                                prog.downloaded = downloaded as u64;
                                if let Some(t) = total {
                                    prog.total = t;
                                }
                            };
                            let on_download_finish = || {
                                // Download finished successfully
                            };
                            match update.download(on_chunk, on_download_finish).await {
                                Ok(bytes) => {
                                    *TAURI_UPDATE_BYTES.lock().unwrap() = Some(bytes);
                                    let mut prog = UPDATE_PROGRESS.lock().unwrap();
                                    prog.stage = AppUpdateStage::Ready;
                                }
                                Err(e) => {
                                    let mut prog = UPDATE_PROGRESS.lock().unwrap();
                                    prog.stage = AppUpdateStage::Error;
                                    prog.error = Some(format!("Tauri download failed: {e}"));
                                }
                            }
                        }
                        Ok(None) => {
                            let mut prog = UPDATE_PROGRESS.lock().unwrap();
                            prog.stage = AppUpdateStage::Error;
                            prog.error = Some("No update available".to_string());
                        }
                        Err(e) => {
                            let mut prog = UPDATE_PROGRESS.lock().unwrap();
                            prog.stage = AppUpdateStage::Error;
                            prog.error = Some(format!("Tauri update check failed: {e}"));
                        }
                    },
                    Err(e) => {
                        let mut prog = UPDATE_PROGRESS.lock().unwrap();
                        prog.stage = AppUpdateStage::Error;
                        prog.error = Some(format!("Tauri updater initialization failed: {e}"));
                    }
                }
            });
            return Json(serde_json::json!({"ok": true}));
        }
    }

    // 2. Fallback to CLI / User-Local path mode (downloading manually via fetch_and_download_update)
    tokio::task::spawn_blocking(|| match fetch_and_download_update() {
        Ok(version) => {
            let mut prog = UPDATE_PROGRESS.lock().unwrap();
            prog.stage = AppUpdateStage::Ready;
            prog.version = Some(version);
        }
        Err(e) => {
            let mut prog = UPDATE_PROGRESS.lock().unwrap();
            prog.stage = AppUpdateStage::Error;
            prog.error = Some(e);
        }
    });

    Json(serde_json::json!({"ok": true}))
}

/// GET /api/v1/app-update/progress
///
/// Return current download/install progress.
pub async fn get_app_update_progress() -> Json<AppUpdateProgress> {
    Json(UPDATE_PROGRESS.lock().unwrap().clone())
}

/// POST /api/v1/app-update/install
///
/// Extract the downloaded binary, write a helper script, and restart the app.
/// The process exits after spawning the helper script.
pub async fn install_app_update(
    identity: Option<Extension<RequestAuth>>,
) -> Json<serde_json::Value> {
    if is_remote_client(identity.as_ref().map(|Extension(auth)| auth)) {
        return Json(serde_json::json!({"ok": false, "error": REMOTE_REFUSED}));
    }
    // Verify the download is ready
    {
        let prog = UPDATE_PROGRESS.lock().unwrap();
        if prog.stage != AppUpdateStage::Ready {
            return Json(serde_json::json!({"ok": false, "error": "Update not ready"}));
        }
    }

    // 1. Try GUI mode / AppBundle using Tauri updater first
    #[cfg(feature = "gui")]
    {
        if crate::cli::gui::TAURI_APP.get().is_some() {
            let update_opt = TAURI_UPDATE.lock().unwrap().take();
            let bytes_opt = TAURI_UPDATE_BYTES.lock().unwrap().take();
            if let (Some(update), Some(bytes)) = (update_opt, bytes_opt) {
                UPDATE_PROGRESS.lock().unwrap().stage = AppUpdateStage::Installing;
                match update.install(bytes) {
                    Ok(_) => {
                        tokio::spawn(async move {
                            tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
                            std::process::exit(0);
                        });
                        return Json(serde_json::json!({"ok": true}));
                    }
                    Err(e) => {
                        let mut prog = UPDATE_PROGRESS.lock().unwrap();
                        prog.stage = AppUpdateStage::Error;
                        prog.error = Some(format!("Tauri installation failed: {e}"));
                    }
                }
            }
        }
    }

    // 2. Fallback to CLI / User-Local path mode (custom helper script replacement & relaunch)
    let current_exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            let mut prog = UPDATE_PROGRESS.lock().unwrap();
            prog.stage = AppUpdateStage::Error;
            prog.error = Some(format!("Cannot determine executable path: {e}"));
            return Json(
                serde_json::json!({"ok": false, "error": "Cannot determine executable path"}),
            );
        }
    };
    #[cfg(not(windows))]
    let current_exe_str = current_exe.to_string_lossy().to_string();

    #[cfg(windows)]
    {
        match prepare_windows_update(&current_exe) {
            Ok(()) => {
                UPDATE_PROGRESS.lock().unwrap().stage = AppUpdateStage::Installing;
                tokio::spawn(async {
                    tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
                    std::process::exit(0);
                });
                Json(serde_json::json!({"ok": true}))
            }
            Err(e) => {
                let mut prog = UPDATE_PROGRESS.lock().unwrap();
                prog.stage = AppUpdateStage::Error;
                prog.error = Some(e.clone());
                Json(serde_json::json!({"ok": false, "error": e}))
            }
        }
    }

    #[cfg(not(windows))]
    {
        UPDATE_PROGRESS.lock().unwrap().stage = AppUpdateStage::Installing;

        // Extract the archive to a temp directory
        let _ = std::fs::create_dir_all("/tmp/grove-update-extract");
        let extract_out = std::process::Command::new("tar")
            .args([
                "-xzf",
                update_archive_path()
                    .to_str()
                    .unwrap_or("/tmp/grove-update.tar.gz"),
                "-C",
                "/tmp/grove-update-extract",
                "--strip-components=1",
            ])
            .output();

        match extract_out {
            Err(e) => {
                let mut prog = UPDATE_PROGRESS.lock().unwrap();
                prog.stage = AppUpdateStage::Error;
                prog.error = Some(format!("Extraction failed: {e}"));
                return Json(serde_json::json!({"ok": false, "error": "Extraction failed"}));
            }
            Ok(output) if !output.status.success() => {
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let mut prog = UPDATE_PROGRESS.lock().unwrap();
                prog.stage = AppUpdateStage::Error;
                prog.error = Some(format!("Extraction error: {stderr}"));
                return Json(serde_json::json!({"ok": false, "error": "Extraction failed"}));
            }
            _ => {}
        }

        if let Err(e) = std::fs::copy(
            "/tmp/grove-update-extract/grove",
            "/tmp/grove-update-binary",
        ) {
            let mut prog = UPDATE_PROGRESS.lock().unwrap();
            prog.stage = AppUpdateStage::Error;
            prog.error = Some(format!("Failed to copy binary: {e}"));
            return Json(serde_json::json!({"ok": false, "error": "Failed to copy binary"}));
        }

        // Get current arguments to relaunch the server identically
        let args: Vec<String> = std::env::args().collect();
        let args_str = args[1..].join(" ");

        // Write the helper script that replaces the binary and re-launches the app
        let script = format!(
            "#!/bin/bash\n\
         sleep 1\n\
         cp /tmp/grove-update-binary {exe}\n\
         chmod +x {exe}\n\
         nohup {exe} {args_str} >/dev/null 2>&1 &\n\
         rm -rf /tmp/grove-update-binary \"{archive}\" /tmp/grove-update-extract\n\
         rm -f \"$0\"\n",
            exe = current_exe_str,
            args_str = args_str,
            archive = update_archive_path().display(),
        );

        if let Err(e) = std::fs::write("/tmp/grove-updater.sh", &script) {
            let mut prog = UPDATE_PROGRESS.lock().unwrap();
            prog.stage = AppUpdateStage::Error;
            prog.error = Some(format!("Failed to write updater script: {e}"));
            return Json(
                serde_json::json!({"ok": false, "error": "Failed to write updater script"}),
            );
        }

        let _ = std::process::Command::new("chmod")
            .args(["+x", "/tmp/grove-updater.sh"])
            .output();

        let _ = std::process::Command::new("bash")
            .arg("/tmp/grove-updater.sh")
            .spawn();

        // Give the HTTP response time to reach the client before we exit
        tokio::spawn(async {
            tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
            std::process::exit(0);
        });

        Json(serde_json::json!({"ok": true}))
    }
}

#[cfg(test)]
mod tests {
    use super::{is_remote_client, release_target, RequestAuth};

    #[test]
    fn this_machine_may_update_and_other_devices_may_not() {
        // `grove web` / `grove gui`: no sign-in, this machine.
        assert!(!is_remote_client(None));
        assert!(!is_remote_client(Some(&RequestAuth::master())));
    }

    #[test]
    fn release_assets_match_platform() {
        assert_eq!(
            release_target("windows", "x86_64"),
            Some(("x86_64-pc-windows-msvc", ".zip"))
        );
        assert_eq!(
            release_target("windows", "aarch64"),
            Some(("aarch64-pc-windows-msvc", ".zip"))
        );
        assert_eq!(
            release_target("macos", "x86_64"),
            Some(("x86_64-apple-darwin", ".tar.gz"))
        );
        assert_eq!(release_target("linux", "x86_64"), None);
    }
}
