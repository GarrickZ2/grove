//! `app.json`: what an App is called, the tables it keeps and what it asks to use.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FILE: &str = "app.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tables: BTreeMap<String, Table>,
    #[serde(default)]
    pub access: Access,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Table {
    /// Field name → `string`, `integer`, `number`, `boolean` or `json`; a
    /// trailing `?` makes it optional.
    pub fields: BTreeMap<String, String>,
}

/// What the App asks to use beyond its own data. Nothing here works until the
/// user allows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Access {
    /// Name used in code → folder on this computer, read only.
    #[serde(default)]
    pub folders: BTreeMap<String, String>,
    /// Hosts `ctx.fetch` may reach, over HTTPS.
    #[serde(default)]
    pub network: Vec<String>,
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
    for name in manifest.access.folders.keys() {
        if !is_name(name) {
            return Err(format!(
                "app.json: `{name}` is not a valid folder name in `access.folders`"
            ));
        }
    }
    for host in &mut manifest.access.network {
        *host = host.trim().to_ascii_lowercase();
        if !is_host(host) {
            return Err(format!(
                "app.json: `{host}` in `access.network` must be a plain host name such as api.example.com"
            ));
        }
    }
    manifest.access.network.sort();
    manifest.access.network.dedup();
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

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
