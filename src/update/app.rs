//! `Grove.app` made on this Mac from the installed CLI (`grove app install`).
//!
//! The app is a shell around the CLI the user installed with Homebrew,
//! install.sh or cargo: its executable is a copy of that CLI, and its
//! Info.plist records where the CLI lives (`GroveOrigin*`). Updates always go
//! to the CLI through its own channel; the app is then rebuilt from the new
//! CLI. Built here, the app carries no quarantine flag, so Gatekeeper never
//! stops it, signed or not.
//!
//! A `Grove.app` without these keys is the DMG build and is left alone.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::{Path, PathBuf};

use semver::Version;

use super::InstallMethod;

const BUNDLE_NAME: &str = "Grove.app";
/// Not `com.grove.app`: that is the DMG build's, and the notification helper's
/// in ~/.grove. Sharing it, macOS would mix their permissions and could open
/// one for the other. `grove://` links reach whichever claims the scheme.
pub const BUNDLE_ID: &str = "com.grove.app.local";

/// Shown when an app had to be signed ad hoc (no signing certificate on this
/// Mac): macOS ties the permissions it granted to the old signature.
pub const PERMISSIONS_NOTE: &str = "macOS may ask again for what it allowed Grove.app before (Accessibility, Screen Recording, folder access): each rebuilt app has a new signature. Re-allow them in System Settings > Privacy & Security if a feature stops working.";

/// The certificate every app made on this Mac is signed with. macOS keeps
/// what it allowed the app across rebuilds only while the signing
/// certificate stays the same, so it is made once per Mac and kept in the
/// login keychain.
const SIGNING_IDENTITY: &str = "Grove Local Signing";

/// Whether this Mac has the signing certificate.
pub fn has_signing_identity() -> bool {
    std::process::Command::new("security")
        .args(["find-identity", "-v", "-p", "codesigning"])
        .output()
        .is_ok_and(|out| String::from_utf8_lossy(&out.stdout).contains(SIGNING_IDENTITY))
}

/// Make the signing certificate in the login keychain. macOS asks for the
/// user's password once, to trust it for code signing.
fn create_signing_identity() -> Result<(), String> {
    let dir = tempfile::tempdir().map_err(|e| format!("could not make a temp folder: {e}"))?;
    let path = |name: &str| dir.path().join(name);
    std::fs::write(
        path("cert.cnf"),
        format!(
            "[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n\
             [dn]\nCN={SIGNING_IDENTITY}\n\
             [ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\n\
             extendedKeyUsage=critical,codeSigning\n"
        ),
    )
    .map_err(|e| format!("could not write the certificate request: {e}"))?;
    let run = |program: &str, args: &[&std::ffi::OsStr]| -> Result<(), String> {
        let out = std::process::Command::new(program)
            .args(args)
            .output()
            .map_err(|e| format!("could not run {program}: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!(
                "{program} failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ))
        }
    };
    let os = |s: &'static str| std::ffi::OsStr::new(s);
    let (cnf, key, cert, p12) = (
        path("cert.cnf"),
        path("key.pem"),
        path("cert.pem"),
        path("id.p12"),
    );
    run(
        "/usr/bin/openssl",
        &[
            os("req"),
            os("-x509"),
            os("-newkey"),
            os("rsa:2048"),
            os("-nodes"),
            os("-days"),
            os("36500"),
            os("-config"),
            cnf.as_os_str(),
            os("-keyout"),
            key.as_os_str(),
            os("-out"),
            cert.as_os_str(),
        ],
    )?;
    run(
        "/usr/bin/openssl",
        &[
            os("pkcs12"),
            os("-export"),
            os("-inkey"),
            key.as_os_str(),
            os("-in"),
            cert.as_os_str(),
            os("-out"),
            p12.as_os_str(),
            os("-passout"),
            os("pass:grove"),
        ],
    )?;
    let keychain = dirs::home_dir()
        .ok_or("could not find the home folder")?
        .join("Library/Keychains/login.keychain-db");
    // Leftovers of an earlier try that was never trusted (its prompt was
    // cancelled) would make the name ambiguous once one is.
    for _ in 0..8 {
        let removed = std::process::Command::new("security")
            .args(["delete-identity", "-c", SIGNING_IDENTITY])
            .arg(&keychain)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        if !removed {
            break;
        }
    }
    run(
        "security",
        &[
            os("import"),
            p12.as_os_str(),
            os("-k"),
            keychain.as_os_str(),
            os("-P"),
            os("grove"),
            os("-T"),
            os("/usr/bin/codesign"),
        ],
    )?;
    run(
        "security",
        &[
            os("add-trusted-cert"),
            os("-r"),
            os("trustRoot"),
            os("-p"),
            os("codeSign"),
            os("-k"),
            keychain.as_os_str(),
            cert.as_os_str(),
        ],
    )?;
    if has_signing_identity() {
        Ok(())
    } else {
        Err("the certificate was made but macOS does not offer it for signing".into())
    }
}

/// The identity to sign the app with: this Mac's certificate, made the first
/// time it is needed; ad hoc (`-`) when it can't be had, or in tests.
fn signing_identity() -> &'static str {
    if cfg!(test) {
        return "-";
    }
    if has_signing_identity() {
        return SIGNING_IDENTITY;
    }
    println!("Making a signing certificate for Grove.app, so macOS keeps its permissions across updates. macOS asks for your password once.");
    match create_signing_identity() {
        Ok(()) => SIGNING_IDENTITY,
        Err(error) => {
            eprintln!("[app] signing ad hoc instead: {error}");
            "-"
        }
    }
}
const ORIGIN_KEY: &str = "GroveOrigin";
const ORIGIN_BINARY_KEY: &str = "GroveOriginBinary";

const NO_GUI: &str = "this Grove was built without the desktop window, so it cannot make Grove.app. Install a build with it (`cargo install grove-rs --features gui`, Homebrew or install.sh) and run `grove app install` from that";

/// Where the CLI behind an app came from.
#[derive(Debug, Clone)]
pub struct Origin {
    pub method: InstallMethod,
    /// The CLI's stable path (for Homebrew `<prefix>/bin/grove`, not the
    /// versioned Cellar path, which goes away on upgrade).
    pub binary: PathBuf,
}

/// A `Grove.app` on disk.
#[derive(Debug, Clone)]
pub struct Bundle {
    pub path: PathBuf,
    pub version: Option<String>,
    /// `None` for an app this module did not make (the DMG build).
    pub origin: Option<Origin>,
}

fn candidate_paths() -> Vec<PathBuf> {
    let mut paths = vec![PathBuf::from("/Applications").join(BUNDLE_NAME)];
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join("Applications").join(BUNDLE_NAME));
    }
    paths
}

fn read_bundle(path: &Path) -> Option<Bundle> {
    let plist = plist::Value::from_file(path.join("Contents/Info.plist")).ok()?;
    let dict = plist.as_dictionary()?;
    let text = |key: &str| dict.get(key).and_then(|v| v.as_string()).map(String::from);
    let origin = match (text(ORIGIN_KEY), text(ORIGIN_BINARY_KEY)) {
        (Some(method), Some(binary)) => Some(Origin {
            method: InstallMethod::from_key(&method),
            binary: PathBuf::from(binary),
        }),
        _ => None,
    };
    Some(Bundle {
        path: path.to_path_buf(),
        version: text("CFBundleShortVersionString"),
        origin,
    })
}

/// The app `grove app install` made, if there is one.
pub fn find_installed() -> Option<Bundle> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    candidate_paths()
        .iter()
        .filter_map(|path| read_bundle(path))
        .find(|bundle| bundle.origin.is_some())
}

/// Whether the app at `app` was made from the CLI at `binary`. Only that CLI
/// rebuilds it: another channel's `grove upgrade` must not take it over.
pub fn made_from(app: &Path, binary: &Path) -> bool {
    read_bundle(app)
        .and_then(|bundle| bundle.origin)
        .is_some_and(|origin| same_file(&origin.binary, binary))
}

/// The bundle this process runs from, if it runs from one.
pub fn current_bundle() -> Option<Bundle> {
    let exe = std::env::current_exe().ok()?;
    if !exe.to_string_lossy().contains(".app/Contents/MacOS/") {
        return None;
    }
    // <bundle>/Contents/MacOS/<exe>
    read_bundle(exe.parent()?.parent()?.parent()?)
}

/// The installed CLI this process is, as an app's origin.
#[cfg(target_os = "macos")]
fn origin_of_current_exe() -> Result<Origin, String> {
    let exe = std::env::current_exe().map_err(|e| format!("could not locate Grove: {e}"))?;
    let method = super::detect_install_method();
    if method == InstallMethod::AppBundle {
        return Err(
            "run `grove app install` from the Grove command-line tool, not from an app".into(),
        );
    }
    Ok(Origin {
        binary: stable_binary(method, &exe),
        method,
    })
}

/// The path that keeps naming the installed CLI across updates.
pub fn stable_binary(method: InstallMethod, exe: &Path) -> PathBuf {
    match method {
        InstallMethod::Homebrew => homebrew_stable_path(exe).unwrap_or_else(|| exe.to_path_buf()),
        _ => exe.to_path_buf(),
    }
}

/// `/opt/homebrew/Cellar/grove/1.2.3/bin/grove` → `/opt/homebrew/bin/grove`.
fn homebrew_stable_path(exe: &Path) -> Option<PathBuf> {
    let text = exe.to_string_lossy();
    let prefix = match text.find("/Cellar/") {
        Some(index) => PathBuf::from(&text[..index]),
        // Already the linked path: <prefix>/bin/grove.
        None => exe.parent()?.parent()?.to_path_buf(),
    };
    let linked = prefix.join("bin").join("grove");
    linked.exists().then_some(linked)
}

/// The version a Grove binary reports.
pub fn binary_version(binary: &Path) -> Option<Version> {
    let output = std::process::Command::new(binary)
        .arg("--version")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .last()
        .and_then(|value| Version::parse(value.trim_start_matches('v')).ok())
}

fn own_version() -> Version {
    Version::parse(env!("CARGO_PKG_VERSION")).expect("package version is semver")
}

fn same_file(a: &Path, b: &Path) -> bool {
    use crate::platform::CanonicalPath;
    match (a.canonical(), b.canonical()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// How `install` treats what is already there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallMode {
    /// `grove app install`: make the app, or rebuild ours.
    Install,
    /// `--force`: also replace a Grove.app this module did not make.
    Force,
    /// `--sync`: rebuild ours only; never make one that is not there.
    SyncOnly,
}

/// Make or rebuild the app from this CLI. `at` names the app to rebuild
/// (`--sync --path`, given by the app or the update helper so the very bundle
/// that runs is the one rebuilt, wherever it lives). `Ok(None)` when
/// `SyncOnly` found no app to rebuild.
#[cfg(target_os = "macos")]
pub fn install(mode: InstallMode, at: Option<&Path>) -> Result<Option<PathBuf>, String> {
    // The app runs `grove gui`; a CLI without the desktop window would make
    // an app that quits as soon as it opens.
    if !cfg!(feature = "gui") {
        return Err(NO_GUI.into());
    }
    let origin = origin_of_current_exe()?;
    let Some(target) = install_target(mode, at)? else {
        return Ok(None);
    };
    build_bundle(&origin, &target)?;
    // A rebuilt app has the default icon again.
    #[cfg(feature = "gui")]
    {
        let (style, is_light) = crate::tray::local_app_icon();
        apply_icon(&target, &style, is_light);
    }
    Ok(Some(target))
}

#[cfg(not(target_os = "macos"))]
pub fn install(_mode: InstallMode, _at: Option<&Path>) -> Result<Option<PathBuf>, String> {
    Err("`grove app` is only available on macOS for now".into())
}

/// Where `install` builds: `Ok(None)` when `SyncOnly` has nothing to rebuild.
#[cfg(target_os = "macos")]
fn install_target(mode: InstallMode, at: Option<&Path>) -> Result<Option<PathBuf>, String> {
    if let Some(path) = at {
        return match read_bundle(path) {
            Some(bundle) if bundle.origin.is_some() => Ok(Some(bundle.path)),
            _ if mode == InstallMode::SyncOnly => Ok(None),
            Some(_) if mode != InstallMode::Force => Err(format!(
                "{} was not made by `grove app install`. Remove it, or run `grove app install --force` to replace it",
                path.display()
            )),
            _ => Ok(Some(path.to_path_buf())),
        };
    }
    Ok(Some(match find_installed() {
        Some(ours) => ours.path,
        None if mode == InstallMode::SyncOnly => return Ok(None),
        None => {
            let foreign = candidate_paths().into_iter().find(|path| path.exists());
            match foreign {
                Some(path) if mode == InstallMode::Force => path,
                Some(path) => {
                    return Err(format!(
                        "{} is already there (the DMG build?). Remove it, or run `grove app install --force` to replace it",
                        path.display()
                    ))
                }
                None => default_target()?,
            }
        }
    }))
}

/// /Applications when this user can write there, else ~/Applications.
#[cfg(target_os = "macos")]
fn default_target() -> Result<PathBuf, String> {
    let system = PathBuf::from("/Applications");
    if writable(&system) {
        return Ok(system.join(BUNDLE_NAME));
    }
    let home = dirs::home_dir().ok_or("could not find the home folder")?;
    let user = home.join("Applications");
    std::fs::create_dir_all(&user)
        .map_err(|e| format!("could not create {}: {e}", user.display()))?;
    Ok(user.join(BUNDLE_NAME))
}

#[cfg(target_os = "macos")]
fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".grove-write-test-{}", std::process::id()));
    match std::fs::File::create(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(probe);
            true
        }
        Err(_) => false,
    }
}

/// Build the bundle beside `target`, then swap it in with renames, so a
/// running copy keeps its files and the app is never half written.
#[cfg(target_os = "macos")]
fn build_bundle(origin: &Origin, target: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let parent = target.parent().ok_or("invalid app location")?;
    let pid = std::process::id();
    let staging = parent.join(format!(".Grove.app.staging-{pid}"));
    let retired = parent.join(format!(".Grove.app.old-{pid}"));
    let _ = std::fs::remove_dir_all(&staging);

    let fail = |what: &str, error: std::io::Error| {
        let _ = std::fs::remove_dir_all(&staging);
        format!("could not {what}: {error}")
    };

    let contents = staging.join("Contents");
    let macos = contents.join("MacOS");
    let resources = contents.join("Resources");
    std::fs::create_dir_all(&macos).map_err(|e| fail("create the app", e))?;
    std::fs::create_dir_all(&resources).map_err(|e| fail("create the app", e))?;

    let exe = std::env::current_exe().map_err(|e| fail("locate Grove", e))?;
    let bundled = macos.join("grove");
    std::fs::copy(&exe, &bundled).map_err(|e| fail("copy Grove into the app", e))?;
    std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| fail("make the app executable", e))?;
    std::fs::write(resources.join("AppIcon.icns"), crate::hooks::ICON_ICNS)
        .map_err(|e| fail("write the app icon", e))?;
    info_plist(origin)
        .to_file_xml(contents.join("Info.plist"))
        .map_err(|e| {
            let _ = std::fs::remove_dir_all(&staging);
            format!("could not write Info.plist: {e}")
        })?;

    // Apple silicon runs nothing unsigned. Nothing here was downloaded by a
    // browser, so Gatekeeper does not look at it.
    let sign = |identity: &str| {
        std::process::Command::new("codesign")
            .args([
                "--force",
                "--deep",
                "-s",
                identity,
                "--identifier",
                BUNDLE_ID,
            ])
            .arg(&staging)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    };
    let identity = signing_identity();
    // The certificate can't always be used (a locked keychain over SSH, a
    // refused prompt): sign ad hoc then, as before, rather than fail.
    let signed = sign(identity) || (identity != "-" && sign("-"));
    if !signed {
        let _ = std::fs::remove_dir_all(&staging);
        return Err("could not sign the app (codesign failed)".into());
    }

    let had_old = target.exists();
    if had_old {
        let _ = std::fs::remove_dir_all(&retired);
        std::fs::rename(target, &retired).map_err(|e| fail("replace the old app", e))?;
    }
    if let Err(error) = std::fs::rename(&staging, target) {
        if had_old {
            let _ = std::fs::rename(&retired, target);
        }
        return Err(fail("put the app in place", error));
    }
    if had_old {
        let _ = std::fs::remove_dir_all(&retired);
    }

    // Tests build into a temp folder the system should not remember.
    if !cfg!(test) {
        lsregister(&["-f"], target);
    }
    Ok(())
}

/// The file macOS keeps a bundle's custom icon in.
#[cfg(all(target_os = "macos", feature = "gui"))]
const CUSTOM_ICON: &str = "Icon\r";
/// On that file: which of Grove's icons it holds.
#[cfg(all(target_os = "macos", feature = "gui"))]
const ICON_MARK: &std::ffi::CStr = c"com.grove.app-icon";

/// Give the app this process runs from the icon chosen in Settings. The Dock
/// tile set at run time lasts only while Grove runs; Spotlight, Finder and
/// Launchpad read the bundle's own. Call it on the main thread.
#[cfg(all(target_os = "macos", feature = "gui"))]
pub fn sync_current_icon(style: &str, is_light: bool) {
    if let Some(bundle) = current_bundle().filter(|bundle| bundle.origin.is_some()) {
        apply_icon(&bundle.path, style, is_light);
    }
}

/// Set the bundle's custom icon, as Finder's Get Info does. The signed
/// contents stay as they are, so macOS keeps what it allowed the app. Not
/// having the icon is no reason to fail an install: problems are only logged.
#[cfg(all(target_os = "macos", feature = "gui"))]
fn apply_icon(app: &Path, style: &str, is_light: bool) {
    let mark = format!("{style}-{}", if is_light { "light" } else { "dark" });
    let icon_file = app.join(CUSTOM_ICON);
    if icon_mark(&icon_file).as_deref() == Some(mark.as_bytes()) {
        return;
    }
    let Some(png) = crate::app_icons::png(style, is_light) else {
        return;
    };
    if !set_custom_icon(app, &png) {
        eprintln!("[icon] Could not set the icon of {}", app.display());
        return;
    }
    set_icon_mark(&icon_file, mark.as_bytes());
    if !cfg!(test) {
        lsregister(&["-f"], app);
    }
}

#[cfg(all(target_os = "macos", feature = "gui"))]
fn set_custom_icon(app: &Path, png: &[u8]) -> bool {
    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject, Bool};

    let Ok(path) = std::ffi::CString::new(app.as_os_str().as_encoded_bytes()) else {
        return false;
    };
    autoreleasepool(|_| {
        let (Some(image), Some(string), Some(workspace)) = (
            crate::tray::dock_image_from_png(png),
            AnyClass::get("NSString"),
            AnyClass::get("NSWorkspace"),
        ) else {
            return false;
        };
        unsafe {
            let path: *mut AnyObject = msg_send![string, stringWithUTF8String: path.as_ptr()];
            let workspace: *mut AnyObject = msg_send![workspace, sharedWorkspace];
            if path.is_null() || workspace.is_null() {
                return false;
            }
            let done: Bool = msg_send![workspace, setIcon: &*image, forFile: path, options: 0usize];
            done.as_bool()
        }
    })
}

#[cfg(all(target_os = "macos", feature = "gui"))]
fn icon_mark(file: &Path) -> Option<Vec<u8>> {
    let file = std::ffi::CString::new(file.as_os_str().as_encoded_bytes()).ok()?;
    let mut value = vec![0u8; 128];
    // SAFETY: both strings end in NUL and `value` is writable for its length.
    let size = unsafe {
        libc::getxattr(
            file.as_ptr(),
            ICON_MARK.as_ptr(),
            value.as_mut_ptr().cast(),
            value.len(),
            0,
            0,
        )
    };
    value.truncate(usize::try_from(size).ok()?);
    Some(value)
}

#[cfg(all(target_os = "macos", feature = "gui"))]
fn set_icon_mark(file: &Path, mark: &[u8]) {
    let Ok(file) = std::ffi::CString::new(file.as_os_str().as_encoded_bytes()) else {
        return;
    };
    // SAFETY: both strings end in NUL and `mark` is readable for its length.
    // Without the mark the same icon is only set once more.
    unsafe {
        libc::setxattr(
            file.as_ptr(),
            ICON_MARK.as_ptr(),
            mark.as_ptr().cast(),
            mark.len(),
            0,
            0,
        );
    }
}

#[cfg(target_os = "macos")]
fn lsregister(args: &[&str], app: &Path) {
    const LSREGISTER: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    let _ = std::process::Command::new(LSREGISTER)
        .args(args)
        .arg(app)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(target_os = "macos")]
fn info_plist(origin: &Origin) -> plist::Value {
    use plist::{Dictionary, Value};

    // The DMG build's privacy strings, so both builds ask for the same things.
    let mut dict = plist::from_bytes::<Dictionary>(include_bytes!("../../src-tauri/Info.plist"))
        .unwrap_or_default();
    let version = env!("CARGO_PKG_VERSION");
    let mut set = |key: &str, value: Value| {
        dict.insert(key.to_string(), value);
    };
    set("CFBundleIdentifier", BUNDLE_ID.into());
    set("CFBundleName", "Grove".into());
    set("CFBundleDisplayName", "Grove".into());
    set("CFBundleExecutable", "grove".into());
    set("CFBundleIconFile", "AppIcon".into());
    set("CFBundlePackageType", "APPL".into());
    set("CFBundleInfoDictionaryVersion", "6.0".into());
    set("CFBundleShortVersionString", version.into());
    set("CFBundleVersion", version.into());
    set("LSMinimumSystemVersion", "10.15".into());
    set(
        "LSApplicationCategoryType",
        "public.app-category.developer-tools".into(),
    );
    set("NSHighResolutionCapable", true.into());
    let mut scheme = Dictionary::new();
    scheme.insert("CFBundleURLName".into(), BUNDLE_ID.into());
    scheme.insert(
        "CFBundleURLSchemes".into(),
        Value::Array(vec!["grove".into()]),
    );
    set(
        "CFBundleURLTypes",
        Value::Array(vec![Value::Dictionary(scheme)]),
    );
    set(ORIGIN_KEY, origin.method.key().into());
    set(
        ORIGIN_BINARY_KEY,
        origin.binary.to_string_lossy().into_owned().into(),
    );
    Value::Dictionary(dict)
}

/// Remove the app `grove app install` made. Returns where it was.
pub fn uninstall() -> Result<Option<PathBuf>, String> {
    let Some(bundle) = find_installed() else {
        return Ok(None);
    };
    #[cfg(target_os = "macos")]
    lsregister(&["-u"], &bundle.path);
    std::fs::remove_dir_all(&bundle.path)
        .map_err(|e| format!("could not remove {}: {e}", bundle.path.display()))?;
    Ok(Some(bundle.path))
}

/// Rebuild our app when it holds another version than this CLI and this CLI
/// is the one it was made from (a `brew upgrade` run in a terminal, say).
pub fn sync_if_stale() {
    let Some(bundle) = find_installed() else {
        return;
    };
    let Some(origin) = &bundle.origin else {
        return;
    };
    if bundle.version.as_deref() == Some(env!("CARGO_PKG_VERSION")) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if !same_file(&exe, &origin.binary) {
        return;
    }
    match install(InstallMode::SyncOnly, Some(&bundle.path)) {
        Ok(Some(_)) => {}
        Ok(None) => eprintln!("Could not update {}", bundle.path.display()),
        Err(error) => eprintln!("Could not update {}: {error}", bundle.path.display()),
    }
}

/// Rebuild the app at `app` with the CLI at `binary` (a new version, run as
/// its own process so the app gets that version's executable). The path is
/// passed on, so the CLI rebuilds this very bundle even outside Applications
/// or beside a second copy; a CLI that rebuilt nothing exits non-zero.
pub fn sync_from(binary: &Path, app: &Path) -> Result<(), String> {
    let status = std::process::Command::new(binary)
        .args(sync_args(app))
        .status()
        .map_err(|e| format!("could not run {}: {e}", binary.display()))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("`grove app install --sync` exited with {status}"))
    }
}

fn sync_args(app: &Path) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> = ["app", "install", "--sync", "--path"]
        .map(Into::into)
        .into();
    args.push(app.as_os_str().to_owned());
    args
}

/// The version the app at `app` holds now.
pub fn bundle_version(app: &Path) -> Option<Version> {
    read_bundle(app)?
        .version
        .and_then(|version| Version::parse(&version).ok())
}

/// Open the app; `args` reach it only when it is not already running.
pub fn open(app: &Path, args: &[String]) -> Result<(), String> {
    let mut command = std::process::Command::new("open");
    command.arg(app);
    if !args.is_empty() {
        command.arg("--args").args(args);
    }
    let status = command
        .status()
        .map_err(|e| format!("could not open {}: {e}", app.display()))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("`open {}` exited with {status}", app.display()))
    }
}

/// `grove gui` from a terminal: open the installed app instead of starting a
/// second, unbundled copy. Returns whether it did.
pub fn open_instead_of_gui(port: u16, remote_url: Option<&str>) -> bool {
    if current_bundle().is_some() {
        return false;
    }
    let Some(bundle) = find_installed() else {
        return false;
    };
    // Only the app made from this very Grove: a dev build (`cargo run`) or
    // a second install from another channel runs itself.
    let made_from_this = std::env::current_exe()
        .ok()
        .is_some_and(|exe| made_from(&bundle.path, &exe));
    if !made_from_this {
        return false;
    }
    sync_if_stale();
    let mut args = Vec::new();
    if port != 3001 || remote_url.is_some() {
        args = vec!["gui".to_string(), "--port".to_string(), port.to_string()];
        if let Some(url) = remote_url {
            args.extend(["--remote-url".to_string(), url.to_string()]);
        }
    }
    match open(&bundle.path, &args) {
        Ok(()) => {
            println!("Opening {}", bundle.path.display());
            true
        }
        Err(error) => {
            eprintln!("{error}; starting Grove here instead.");
            false
        }
    }
}

/// Started as our app while its CLI has since moved on (upgraded in a
/// terminal): rebuild the app from the CLI and reopen it. Returns `true` when
/// it did and this process should quit.
pub fn relaunch_if_superseded() -> bool {
    let Some(bundle) = current_bundle() else {
        return false;
    };
    let Some(origin) = &bundle.origin else {
        return false;
    };
    if !origin.binary.exists() {
        eprintln!(
            "[app] {} is gone; this app keeps running as Grove {}",
            origin.binary.display(),
            env!("CARGO_PKG_VERSION")
        );
        return false;
    }
    let Some(cli_version) = binary_version(&origin.binary) else {
        return false;
    };
    if cli_version <= own_version() {
        return false;
    }
    if let Err(error) = sync_from(&origin.binary, &bundle.path) {
        eprintln!("[app] could not update the app to {cli_version}: {error}");
        return false;
    }
    // Reopen only an app that moved on: reopening the same version would
    // land right back here, over and over.
    if !bundle_version(&bundle.path).is_some_and(|version| version > own_version()) {
        eprintln!(
            "[app] {} still holds Grove {}; keeping this one open",
            bundle.path.display(),
            env!("CARGO_PKG_VERSION")
        );
        return false;
    }
    reopen_after_exit(&bundle.path).is_ok()
}

/// Reopen `app` once this process has exited.
pub fn reopen_after_exit(app: &Path) -> Result<(), String> {
    let mut command = std::process::Command::new("/bin/sh");
    command
        .args([
            "-c",
            r#"while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec open "$2""#,
            "sh",
        ])
        .arg(std::process::id().to_string())
        .arg(app)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::platform::detach_from_terminal(&mut command);
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("could not schedule the reopen: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)] // Homebrew is not on Windows, and its paths use `/`.
    #[test]
    fn homebrew_cellar_path_maps_to_linked_binary() {
        let dir = tempfile::tempdir().unwrap();
        let prefix = dir.path();
        let cellar = prefix.join("Cellar/grove/1.2.3/bin");
        std::fs::create_dir_all(&cellar).unwrap();
        std::fs::create_dir_all(prefix.join("bin")).unwrap();
        std::fs::write(cellar.join("grove"), "").unwrap();
        std::fs::write(prefix.join("bin/grove"), "").unwrap();
        assert_eq!(
            homebrew_stable_path(&cellar.join("grove")),
            Some(prefix.join("bin/grove"))
        );
        assert_eq!(
            homebrew_stable_path(&prefix.join("bin/grove")),
            Some(prefix.join("bin/grove"))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn bundle_is_signed_and_swapped_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("Grove.app");
        let origin = Origin {
            method: InstallMethod::Homebrew,
            binary: PathBuf::from("/opt/homebrew/bin/grove"),
        };
        for _ in 0..2 {
            // The second build replaces the first.
            build_bundle(&origin, &target).unwrap();
            let verified = std::process::Command::new("codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&target)
                .status()
                .unwrap();
            assert!(verified.success());
            let bundle = read_bundle(&target).unwrap();
            assert_eq!(bundle.origin.unwrap().method, InstallMethod::Homebrew);
            assert!(target.join("Contents/MacOS/grove").exists());
            assert!(target.join("Contents/Resources/AppIcon.icns").exists());
        }
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name())
            .filter(|name| name != "Grove.app")
            .collect();
        assert!(leftovers.is_empty(), "left behind: {leftovers:?}");
    }

    #[cfg(all(target_os = "macos", feature = "gui"))]
    #[test]
    fn the_chosen_icon_is_set_on_the_app_and_keeps_its_signature() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("Grove.app");
        let origin = Origin {
            method: InstallMethod::Homebrew,
            binary: PathBuf::from("/opt/homebrew/bin/grove"),
        };
        build_bundle(&origin, &target).unwrap();
        let file = target.join(CUSTOM_ICON);
        let icon = || std::fs::read(file.join("..namedfork/rsrc")).unwrap();

        apply_icon(&target, "pixel", false);
        let pixel = icon();
        assert!(!pixel.is_empty());
        assert_eq!(icon_mark(&file).unwrap(), b"pixel-dark");

        apply_icon(&target, "moss", true);
        assert_ne!(icon(), pixel);
        assert_eq!(icon_mark(&file).unwrap(), b"moss-light");

        // An unknown one changes nothing.
        apply_icon(&target, "missing", true);
        assert_eq!(icon_mark(&file).unwrap(), b"moss-light");

        let verified = std::process::Command::new("codesign")
            .arg("--verify")
            .arg(&target)
            .status()
            .unwrap();
        assert!(verified.success());

        // A rebuild starts over, so `install` sets it again.
        build_bundle(&origin, &target).unwrap();
        assert_eq!(icon_mark(&file), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_origin_cli_owns_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let brew = dir.path().join("brew-grove");
        let script = dir.path().join("script-grove");
        std::fs::write(&brew, "").unwrap();
        std::fs::write(&script, "").unwrap();
        let target = dir.path().join("Grove.app");
        let origin = Origin {
            method: InstallMethod::Homebrew,
            binary: brew.clone(),
        };
        build_bundle(&origin, &target).unwrap();
        assert!(made_from(&target, &brew));
        assert!(!made_from(&target, &script));
        assert!(!made_from(&dir.path().join("Missing.app"), &brew));
    }

    #[test]
    fn sync_names_the_bundle_to_rebuild() {
        let args = sync_args(Path::new("/Users/me/Desktop/Grove.app"));
        assert_eq!(
            args,
            [
                "app",
                "install",
                "--sync",
                "--path",
                "/Users/me/Desktop/Grove.app"
            ]
            .map(std::ffi::OsString::from)
            .to_vec()
        );
    }

    #[cfg(all(target_os = "macos", not(feature = "gui")))]
    #[test]
    fn a_cli_without_the_window_makes_no_app() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("Grove.app");
        assert_eq!(
            install(InstallMode::Install, Some(&target)),
            Err(NO_GUI.to_string())
        );
        assert!(!target.exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn sync_target_is_the_named_bundle_wherever_it_lives() {
        let dir = tempfile::tempdir().unwrap();
        let ours = dir.path().join("Dev/Grove.app");
        let origin = Origin {
            method: InstallMethod::Homebrew,
            binary: PathBuf::from("/opt/homebrew/bin/grove"),
        };
        std::fs::create_dir_all(ours.parent().unwrap()).unwrap();
        build_bundle(&origin, &ours).unwrap();
        assert_eq!(
            install_target(InstallMode::SyncOnly, Some(&ours)).unwrap(),
            Some(ours.clone())
        );
        assert_eq!(
            bundle_version(&ours),
            Some(Version::parse(env!("CARGO_PKG_VERSION")).unwrap())
        );

        // Nothing there, or not ours: a sync rebuilds nothing.
        let missing = dir.path().join("Missing/Grove.app");
        assert_eq!(
            install_target(InstallMode::SyncOnly, Some(&missing)).unwrap(),
            None
        );
        let foreign = dir.path().join("Foreign/Grove.app");
        std::fs::create_dir_all(foreign.join("Contents")).unwrap();
        plist::Value::Dictionary(plist::Dictionary::new())
            .to_file_xml(foreign.join("Contents/Info.plist"))
            .unwrap();
        assert_eq!(
            install_target(InstallMode::SyncOnly, Some(&foreign)).unwrap(),
            None
        );
        assert!(install_target(InstallMode::Install, Some(&foreign)).is_err());
        assert_eq!(
            install_target(InstallMode::Force, Some(&foreign)).unwrap(),
            Some(foreign)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn info_plist_records_origin_and_version() {
        let origin = Origin {
            method: InstallMethod::Homebrew,
            binary: PathBuf::from("/opt/homebrew/bin/grove"),
        };
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Grove.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        info_plist(&origin)
            .to_file_xml(app.join("Contents/Info.plist"))
            .unwrap();
        let bundle = read_bundle(&app).unwrap();
        assert_eq!(bundle.version.as_deref(), Some(env!("CARGO_PKG_VERSION")));
        let plist = plist::Value::from_file(app.join("Contents/Info.plist")).unwrap();
        assert_eq!(
            plist
                .as_dictionary()
                .and_then(|dict| dict.get("CFBundleIdentifier"))
                .and_then(|value| value.as_string()),
            Some(BUNDLE_ID)
        );
        let read = bundle.origin.unwrap();
        assert_eq!(read.method, InstallMethod::Homebrew);
        assert_eq!(read.binary, PathBuf::from("/opt/homebrew/bin/grove"));
    }
}
