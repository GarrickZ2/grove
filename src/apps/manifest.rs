//! `app.json`: what an App is called, the tables it keeps and what it uses.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FILE: &str = "app.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// A picture in the source, by its path from `app.json`.
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub tables: BTreeMap<String, Table>,
    #[serde(default)]
    pub access: Access,
    /// What needs saying about a function. One not named here is an ordinary one.
    #[serde(default)]
    pub functions: BTreeMap<String, FunctionDef>,
    /// Function → how often Grove calls it, such as `5m`, `2h` or `1d`.
    #[serde(default)]
    pub schedules: BTreeMap<String, String>,
    /// Who the App can be shared with, by role name. Without any, Grove's own
    /// two stand in: see [`Manifest::fill_roles`].
    #[serde(default)]
    pub roles: BTreeMap<String, Role>,
    /// `app.json` names no roles, so these are Grove's own.
    #[serde(skip)]
    pub standard_roles: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FunctionDef {
    /// Why it gets `ctx.elevated`, which reads and writes past the caller's role.
    #[serde(default)]
    pub elevated: Option<String>,
}

/// What people with one role may do. Anything not listed is refused.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Role {
    #[serde(default)]
    pub label: String,
    /// Functions they may call.
    #[serde(default)]
    pub call: Vec<String>,
    /// Table → `read:own`, `read:all`, `write:own`, `write:all`, or two of
    /// them such as `read:all, write:own`.
    #[serde(default)]
    pub tables: BTreeMap<String, String>,
    /// The same for the App's files, one of the four.
    #[serde(default)]
    pub files: Option<String>,
    /// Folder in `access` → `read` or `write`, up to what that folder shares.
    #[serde(default)]
    pub folders: BTreeMap<String, Level>,
}

/// What may be done in a folder of the user's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Read,
    /// Reading included.
    Write,
}

/// How much of a table or of the files someone may touch.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reach {
    #[default]
    None,
    /// What they made themselves.
    Own,
    All,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Grant {
    pub read: Reach,
    pub write: Reach,
}

impl Grant {
    pub const ALL: Self = Self {
        read: Reach::All,
        write: Reach::All,
    };

    /// Writing includes reading what one may write.
    pub fn parse(text: &str) -> Option<Self> {
        let mut grant = Self::default();
        for part in text.split(',') {
            let (what, reach) = part.trim().split_once(':')?;
            let reach = match reach {
                "own" => Reach::Own,
                "all" => Reach::All,
                _ => return None,
            };
            match what {
                "read" => grant.read = grant.read.max(reach),
                "write" => {
                    grant.write = grant.write.max(reach);
                    grant.read = grant.read.max(reach);
                }
                _ => return None,
            }
        }
        Some(grant)
    }
}

impl Role {
    pub fn table(&self, name: &str) -> Grant {
        let text = self.tables.get(name).map(String::as_str);
        text.and_then(Grant::parse).unwrap_or_default()
    }

    pub fn files(&self) -> Grant {
        let text = self.files.as_deref();
        text.and_then(Grant::parse).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Table {
    /// Field name → `string`, `integer`, `number`, `boolean` or `json`; a
    /// trailing `?` makes it optional.
    pub fields: BTreeMap<String, String>,
    /// Each row belongs to whoever added it, so a role can be limited to its own.
    #[serde(default)]
    pub owned: bool,
}

/// What the App uses beyond its own data. The user can turn each off.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Access {
    /// Name used in code → folder on this computer.
    #[serde(default)]
    pub folders: BTreeMap<String, Folder>,
    /// Hosts `ctx.fetch` may reach, over HTTPS.
    #[serde(default)]
    pub network: Vec<Host>,
    /// The page may record from the microphone of whoever has it open.
    #[serde(default)]
    pub microphone: bool,
    /// Executables the owner may explicitly authorize, one at a time.
    #[serde(default)]
    pub commands: Vec<String>,
}

/// A folder: only its path when the user alone reads it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "FolderText")]
pub struct Folder {
    pub path: String,
    /// The App may also add, change and remove files in it.
    pub write: bool,
    /// The most people the App is shared with may do in it, once the user
    /// agrees at a release.
    pub share: Option<Level>,
}

#[derive(Deserialize)]
#[serde(
    untagged,
    expecting = "a folder is a path, or { \"path\", \"write\": true, \"share\": \"read\" or \"write\" }"
)]
enum FolderText {
    Path(String),
    Full(FolderFields),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FolderFields {
    path: String,
    #[serde(default)]
    write: bool,
    #[serde(default)]
    share: Option<Level>,
}

impl From<FolderText> for Folder {
    fn from(text: FolderText) -> Self {
        match text {
            FolderText::Path(path) => Self {
                path,
                write: false,
                share: None,
            },
            FolderText::Full(FolderFields { path, write, share }) => Self { path, write, share },
        }
    }
}

/// A host: only its name when functions reach it for the user alone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "HostText")]
pub struct Host {
    pub host: String,
    /// Also for people the App is shared with, once the user agrees.
    pub share: bool,
}

#[derive(Deserialize)]
#[serde(
    untagged,
    expecting = "a host is a name, or { \"host\", \"share\": true }"
)]
enum HostText {
    Name(String),
    Full(HostFields),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HostFields {
    host: String,
    #[serde(default)]
    share: bool,
}

impl From<HostText> for Host {
    fn from(text: HostText) -> Self {
        match text {
            HostText::Name(host) => Self { host, share: false },
            HostText::Full(HostFields { host, share }) => Self { host, share },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FieldType {
    String,
    Integer,
    Number,
    Boolean,
    Json,
}

pub fn field_type(spec: &str) -> Option<(FieldType, bool)> {
    let (name, optional) = match spec.strip_suffix('?') {
        Some(name) => (name, true),
        None => (spec, false),
    };
    let kind = match name {
        "string" => FieldType::String,
        "integer" => FieldType::Integer,
        "number" => FieldType::Number,
        "boolean" => FieldType::Boolean,
        "json" => FieldType::Json,
        _ => return None,
    };
    Some((kind, optional))
}

/// Columns Grove fills in on every table.
pub const RESERVED_FIELDS: &[&str] = &["id", "created_at", "_owner"];

/// Table, field and folder names: they become SQL identifiers and property names.
fn is_name(name: &str) -> bool {
    name.len() <= 48
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_host(host: &str) -> bool {
    host.contains('.')
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
        // An address is not a host name; it also keeps the local network out.
        && host.parse::<std::net::IpAddr>().is_err()
}

pub fn parse(text: &str) -> Result<Manifest, String> {
    let mut manifest: Manifest =
        serde_json::from_str(text).map_err(|error| format!("app.json: {error}"))?;
    manifest.name = manifest.name.trim().to_string();
    if manifest.name.is_empty() || manifest.name.chars().count() > 60 {
        return Err("app.json: `name` must be 1 to 60 characters".into());
    }
    let mut seen_tables = std::collections::HashSet::new();
    for (table, def) in &manifest.tables {
        if !is_name(table) || table.to_ascii_lowercase().starts_with("sqlite_") {
            return Err(format!(
                "app.json: `{table}` is not a valid table name; use letters, digits and _"
            ));
        }
        // SQLite compares names without case.
        if !seen_tables.insert(table.to_ascii_lowercase()) {
            return Err(format!("app.json: two tables are named `{table}`"));
        }
        let mut seen_fields = std::collections::HashSet::new();
        for (field, spec) in &def.fields {
            let lower = field.to_ascii_lowercase();
            if !is_name(field) {
                return Err(format!("app.json: `{table}.{field}` is not a valid field name; use letters, digits and _"));
            }
            if RESERVED_FIELDS.contains(&lower.as_str()) {
                return Err(format!(
                    "app.json: Grove adds `{field}` to every table; remove it from `{table}`"
                ));
            }
            if !seen_fields.insert(lower) {
                return Err(format!(
                    "app.json: `{table}` has two fields named `{field}`"
                ));
            }
            if field_type(spec).is_none() {
                return Err(format!(
                    "app.json: `{table}.{field}` has unknown type `{spec}`; use string, integer, number, boolean or json, with ? when optional"
                ));
            }
        }
    }
    for (name, folder) in &manifest.access.folders {
        if !is_name(name) {
            return Err(format!(
                "app.json: `{name}` is not a valid folder name in `access.folders`"
            ));
        }
        if folder.share == Some(Level::Write) && !folder.write {
            return Err(format!(
                "app.json: the folder `{name}` can't share writing without `\"write\": true`"
            ));
        }
    }
    let mut commands = std::collections::HashSet::new();
    for command in &manifest.access.commands {
        let path = std::path::Path::new(command);
        if command.trim() != command
            || command.chars().any(char::is_control)
            || path.file_name().is_none()
            || (!path.is_absolute() && path.file_name() != Some(path.as_os_str()))
            || path
                .components()
                .any(|part| matches!(part, std::path::Component::ParentDir))
        {
            return Err("app.json: access.commands needs executable names or absolute paths, without arguments".into());
        }
        if !commands.insert(command) {
            return Err(format!("app.json: `{command}` is in access.commands twice"));
        }
    }
    if manifest.schedules.len() > SCHEDULES_MAX {
        return Err(format!(
            "app.json: `schedules` has more than {SCHEDULES_MAX} functions"
        ));
    }
    for (function, every) in &manifest.schedules {
        if interval(every).is_none() {
            return Err(format!(
                "app.json: `{function}` in `schedules` has `{every}`; use a whole number of minutes, hours or days up to 30d, such as 5m, 2h or 1d"
            ));
        }
    }
    check_roles(&mut manifest)?;
    for Host { host, .. } in &mut manifest.access.network {
        *host = host.trim().to_ascii_lowercase();
        if !is_host(host) {
            return Err(format!(
                "app.json: `{host}` in `access.network` must be a plain host name such as api.example.com"
            ));
        }
    }
    let network = &mut manifest.access.network;
    network.sort_by(|a, b| a.host.cmp(&b.host));
    if let Some(twice) = network.windows(2).find(|two| two[0].host == two[1].host) {
        if twice[0] != twice[1] {
            return Err(format!(
                "app.json: `{}` is in `access.network` twice",
                twice[0].host
            ));
        }
    }
    network.dedup();
    Ok(manifest)
}

const SCHEDULES_MAX: usize = 10;
const INTERVAL_MAX_MINUTES: u64 = 30 * 24 * 60;

/// `5m`, `2h` or `1d`.
pub fn interval(text: &str) -> Option<std::time::Duration> {
    let (count, unit) = text.split_at_checked(text.len().checked_sub(1)?)?;
    let unit = match unit {
        "m" => 1,
        "h" => 60,
        "d" => 24 * 60,
        _ => return None,
    };
    if !count.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let minutes = count.parse::<u64>().ok()?.checked_mul(unit)?;
    (1..=INTERVAL_MAX_MINUTES)
        .contains(&minutes)
        .then(|| std::time::Duration::from_secs(minutes * 60))
}

const ICON_BYTES_MAX: u64 = 512 << 10;

/// The App's icon as a `data:` address. It is only ever shown as an image,
/// where an SVG can neither run scripts nor load anything.
pub fn icon(manifest: &Manifest, version: &std::path::Path) -> Result<Option<String>, String> {
    use base64::Engine;
    use std::path::Component;
    let Some(name) = &manifest.icon else {
        return Ok(None);
    };
    let inside = std::path::Path::new(name)
        .components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir));
    let file = version.join(name);
    // The version holds no symlinks, so a path inside it stays inside.
    let size = std::fs::metadata(&file)
        .ok()
        .filter(|meta| inside && meta.is_file())
        .map(|meta| meta.len())
        .ok_or_else(|| format!("app.json: the icon `{name}` is not in the app's source"))?;
    if size > ICON_BYTES_MAX {
        return Err(format!("app.json: the icon `{name}` is larger than 512 KB"));
    }
    let bytes = std::fs::read(&file).map_err(|error| format!("{name}: {error}"))?;
    let mime = if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else if name.to_ascii_lowercase().ends_with(".svg")
        && String::from_utf8_lossy(&bytes).contains("<svg")
    {
        "image/svg+xml"
    } else {
        return Err(format!(
            "app.json: the icon `{name}` must be a PNG, JPEG, WebP or SVG picture"
        ));
    };
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(Some(format!("data:{mime};base64,{data}")))
}

fn check_roles(manifest: &mut Manifest) -> Result<(), String> {
    for (name, role) in &mut manifest.roles {
        if !is_name(name) || name == "owner" {
            return Err(format!("app.json: `{name}` can't be the name of a role"));
        }
        role.label = role.label.trim().to_string();
        if role.label.is_empty() {
            role.label = name.clone();
        }
        if role.label.chars().count() > 40 {
            return Err(format!(
                "app.json: the label of role `{name}` is longer than 40 characters"
            ));
        }
        for (table, grant) in &role.tables {
            let Some(def) = manifest.tables.get(table) else {
                return Err(format!(
                    "app.json: role `{name}` names a table `{table}` that does not exist"
                ));
            };
            let Some(parsed) = Grant::parse(grant) else {
                return Err(format!(
                    "app.json: role `{name}` has `{grant}` for `{table}`; use read:own, read:all, write:own or write:all"
                ));
            };
            if !def.owned && (parsed.read == Reach::Own || parsed.write == Reach::Own) {
                return Err(format!(
                    "app.json: role `{name}` is limited to its own rows in `{table}`; set `\"owned\": true` on that table"
                ));
            }
        }
        for (folder, level) in &role.folders {
            let Some(def) = manifest.access.folders.get(folder) else {
                return Err(format!(
                    "app.json: role `{name}` names a folder `{folder}` that is not in `access.folders`"
                ));
            };
            if def.share < Some(*level) {
                let level = if *level == Level::Write {
                    "write"
                } else {
                    "read"
                };
                return Err(format!(
                    "app.json: role `{name}` needs `\"share\": \"{level}\"` on the folder `{folder}`"
                ));
            }
        }
        if let Some(files) = &role.files {
            if files.contains(',') || Grant::parse(files).is_none() {
                return Err(format!(
                    "app.json: role `{name}` has `{files}` for files; use one of read:own, read:all, write:own or write:all"
                ));
            }
        }
    }
    Ok(())
}

impl Manifest {
    /// Any App can be released: one that names no roles gets a role that only
    /// sees and one that also changes. Seeing never includes a function that
    /// reaches past its caller's role.
    pub fn fill_roles(&mut self, functions: &[String]) {
        if !self.roles.is_empty() {
            return;
        }
        let role = |label: &str, grant: &str, most: Level, call: Vec<String>| Role {
            label: label.into(),
            call,
            tables: self
                .tables
                .keys()
                .map(|table| (table.clone(), grant.to_string()))
                .collect(),
            files: Some(grant.into()),
            folders: (self.access.folders.iter())
                .filter_map(|(name, folder)| Some((name.clone(), folder.share?.min(most))))
                .collect(),
        };
        let elevated = |function: &String| {
            self.functions
                .get(function)
                .is_some_and(|def| def.elevated.is_some())
        };
        let plain = functions.iter().filter(|f| !elevated(f)).cloned().collect();
        // By name, so the one that only sees comes first.
        let roles = BTreeMap::from([
            (
                "reader".into(),
                role("Can view", "read:all", Level::Read, plain),
            ),
            (
                "writer".into(),
                role("Can edit", "write:all", Level::Write, functions.to_vec()),
            ),
        ]);
        self.roles = roles;
        self.standard_roles = true;
    }
}

/// Every function `app.json` names must be in the code.
pub fn check_functions(manifest: &Manifest, functions: &[String]) -> Result<(), String> {
    let called = manifest
        .roles
        .iter()
        .flat_map(|(role, def)| def.call.iter().map(move |f| (format!("role `{role}`"), f)));
    let named = manifest
        .functions
        .keys()
        .map(|f| ("`functions`".to_string(), f));
    let scheduled = manifest
        .schedules
        .keys()
        .map(|f| ("`schedules`".to_string(), f));
    for (place, function) in called.chain(named).chain(scheduled) {
        if !functions.contains(function) {
            return Err(format!(
                "app.json: {place} names `{function}`, which server/index.js does not have"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_and_hosts_say_what_they_allow() {
        let app = |access: &str, roles: &str| {
            parse(&format!(
                r#"{{"name":"a","access":{access},"roles":{roles}}}"#
            ))
        };
        let mut good = app(
            r#"{"folders":{"in":"~/In","films":{"path":"~/Films","share":"read"},"out":{"path":"~/Out","write":true,"share":"write"}},
                "network":["b.example.com",{"host":"A.example.com","share":true}]}"#,
            "{}",
        )
        .unwrap();
        let folders = &good.access.folders;
        assert_eq!((folders["in"].write, folders["in"].share), (false, None));
        assert_eq!(folders["films"].share, Some(Level::Read));
        assert!(folders["out"].write);
        assert_eq!(good.access.network[0].host, "a.example.com");
        assert!(good.access.network[0].share && !good.access.network[1].share);
        good.fill_roles(&[]);
        let reader = &good.roles["reader"].folders;
        assert_eq!(reader.len(), 2, "one that is not shared stays out");
        assert!(reader.values().all(|level| *level == Level::Read));
        assert_eq!(good.roles["writer"].folders["out"], Level::Write);
        assert_eq!(good.roles["writer"].folders["films"], Level::Read);

        let films = r#"{"folders":{"films":{"path":"~/Films","write":true,"share":"read"}}}"#;
        assert!(app(films, r#"{"guest":{"folders":{"films":"read"}}}"#).is_ok());
        for (access, roles, why) in [
            (films, r#"{"guest":{"folders":{"films":"write"}}}"#, "share"),
            (films, r#"{"guest":{"folders":{"x":"read"}}}"#, "not in"),
            (
                r#"{"folders":{"films":"~/Films"}}"#,
                r#"{"guest":{"folders":{"films":"read"}}}"#,
                "share",
            ),
            (
                r#"{"folders":{"f":{"path":"~/F","share":"write"}}}"#,
                "{}",
                "without",
            ),
            (
                r#"{"folders":{"f":{"path":"~/F","shared":true}}}"#,
                "{}",
                "a folder is a path",
            ),
            (
                r#"{"network":["a.example.com",{"host":"a.example.com","share":true}]}"#,
                "{}",
                "twice",
            ),
        ] {
            let error = app(access, roles).unwrap_err();
            assert!(error.contains(why), "{error}");
        }
    }

    #[test]
    fn an_app_without_roles_gets_two() {
        let functions = ["list".to_string(), "total".to_string()];
        let mut app = parse(
            r#"{"name":"a","tables":{"t":{"fields":{}}},"functions":{"total":{"elevated":"Counts"}}}"#,
        )
        .unwrap();
        app.fill_roles(&functions);
        assert!(app.standard_roles);
        assert_eq!(app.roles["reader"].call, ["list"]);
        assert_eq!(app.roles["reader"].table("t").write, Reach::None);
        assert_eq!(app.roles["reader"].files().write, Reach::None);
        assert_eq!(app.roles["writer"].call, functions);
        assert_eq!(app.roles["writer"].table("t"), Grant::ALL);

        let mut own = parse(r#"{"name":"a","roles":{"guest":{}}}"#).unwrap();
        own.fill_roles(&functions);
        assert!(!own.standard_roles && own.roles.len() == 1);
    }

    #[test]
    fn a_grant_reads_what_it_writes() {
        let grant = |text| Grant::parse(text).map(|g| (g.read, g.write));
        assert_eq!(grant("write:own"), Some((Reach::Own, Reach::Own)));
        assert_eq!(grant("read:all, write:own"), Some((Reach::All, Reach::Own)));
        assert_eq!(grant("read:all"), Some((Reach::All, Reach::None)));
        for bad in ["", "all", "read:some", "read:all;write:all", "drop:all"] {
            assert_eq!(grant(bad), None, "{bad}");
        }
    }

    #[test]
    fn roles_that_do_not_add_up_are_refused() {
        let app = |role: &str| {
            format!(
                r#"{{"name":"a","tables":{{"t":{{"fields":{{}}}},"o":{{"fields":{{}},"owned":true}}}},"roles":{role}}}"#
            )
        };
        let good = parse(&app(
            r#"{"guest":{"call":["f"],"tables":{"o":"write:own"}}}"#,
        ))
        .unwrap();
        assert_eq!(good.roles["guest"].label, "guest");
        assert_eq!(good.roles["guest"].table("t"), Grant::default());
        assert!(check_functions(&good, &["f".into()]).is_ok());
        assert!(check_functions(&good, &[]).is_err());
        for bad in [
            r#"{"owner":{}}"#,
            r#"{"guest":{"tables":{"x":"read:all"}}}"#,
            r#"{"guest":{"tables":{"t":"read:own"}}}"#,
            r#"{"guest":{"tables":{"o":"everything"}}}"#,
            r#"{"guest":{"files":"read:all, write:own"}}"#,
        ] {
            assert!(parse(&app(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_icon_is_a_picture_in_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let version = temp.path().join("version");
        std::fs::create_dir_all(version.join("web")).unwrap();
        let write = |file: &str, bytes: &[u8]| std::fs::write(version.join(file), bytes).unwrap();
        write("web/icon.png", b"\x89PNG\r\n");
        write("icon.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>");
        write("page.svg", b"<html></html>");
        write("notes.txt", b"hello");
        write(
            "big.png",
            &[b"\x89PNG".as_slice(), &[0; 600 << 10]].concat(),
        );
        std::fs::write(temp.path().join("outside.png"), b"\x89PNG").unwrap();
        let icon = |name: &str| {
            let manifest = Manifest {
                icon: Some(name.into()),
                ..Manifest::default()
            };
            icon(&manifest, &version)
        };
        let starts = |name: &str, with: &str| icon(name).unwrap().unwrap().starts_with(with);
        assert!(starts("web/icon.png", "data:image/png;base64,"));
        assert!(starts("./icon.svg", "data:image/svg+xml;base64,"));
        let outside = temp.path().join("outside.png").display().to_string();
        for bad in [
            "",
            "web",
            "none.png",
            "page.svg",
            "notes.txt",
            "big.png",
            "../outside.png",
            &outside,
        ] {
            assert!(icon(bad).is_err(), "{bad}");
        }
        assert_eq!(super::icon(&Manifest::default(), &version), Ok(None));
    }

    #[test]
    fn schedules_are_whole_minutes_hours_or_days() {
        let minutes = |text| interval(text).map(|every| every.as_secs() / 60);
        assert_eq!(minutes("5m"), Some(5));
        assert_eq!(minutes("2h"), Some(120));
        assert_eq!(minutes("30d"), Some(30 * 24 * 60));
        for bad in [
            "",
            "m",
            "0m",
            "5",
            "5s",
            "+5m",
            "1.5h",
            "31d",
            "5分",
            "99999999999999999999m",
        ] {
            assert_eq!(minutes(bad), None, "{bad}");
        }
        let app = parse(r#"{"name":"a","schedules":{"sync":"5m"}}"#).unwrap();
        assert!(check_functions(&app, &["sync".into()]).is_ok());
        assert!(check_functions(&app, &[]).is_err());
        assert!(parse(r#"{"name":"a","schedules":{"sync":"often"}}"#).is_err());
    }

    #[test]
    fn a_small_manifest_is_enough() {
        let m = parse(r#"{"name":" Receipts "}"#).unwrap();
        assert_eq!(m.name, "Receipts");
        assert!(m.tables.is_empty() && m.access.folders.is_empty());
    }

    #[test]
    fn bad_names_types_and_hosts_are_refused() {
        for text in [
            r#"{"name":""}"#,
            r#"{"name":"a","tables":{"x\" --":{"fields":{}}}}"#,
            r#"{"name":"a","tables":{"sqlite_master":{"fields":{}}}}"#,
            r#"{"name":"a","tables":{"t":{"fields":{"ID":"string"}}}}"#,
            r#"{"name":"a","tables":{"t":{"fields":{"a":"string","A":"string"}}}}"#,
            r#"{"name":"a","tables":{"t":{"fields":{"a":"text"}}}}"#,
            r#"{"name":"a","access":{"network":["https://a.com"]}}"#,
            r#"{"name":"a","access":{"network":["127.0.0.1"]}}"#,
            r#"{"name":"a","access":{"network":["localhost"]}}"#,
            r#"{"name":"a","access":{"network":["*.a.com"]}}"#,
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
    }
}
