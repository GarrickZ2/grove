//! An App's own database. Code never writes SQL: it names a table, an id and
//! fields, and every name is checked against `app.json`.

use super::manifest::{field_type, FieldType, Grant, Manifest, Reach, Table};
use rusqlite::{params_from_iter, types::Value as Sql, Connection};
use serde_json::{json, Map, Value};
use std::path::Path;

const MAX_BYTES: i64 = 100 << 20;
const PAGE_SIZE: i64 = 4096;
const ROWS_MAX: u64 = 1000;

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(text)?;
    conn.busy_timeout(std::time::Duration::from_secs(2))
        .map_err(text)?;
    conn.execute_batch(&format!(
        "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA max_page_count = {};",
        MAX_BYTES / PAGE_SIZE
    ))
    .map_err(text)?;
    Ok(conn)
}

fn text(error: rusqlite::Error) -> String {
    if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull) {
        return "This app's data is full (100 MB)".into();
    }
    error.to_string()
}

/// Add tables and columns the manifest names. Nothing is ever dropped, so
/// going back to older code finds its data where it was.
pub fn migrate(conn: &Connection, manifest: &Manifest) -> Result<(), String> {
    for (name, table) in &manifest.tables {
        conn.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS \"{name}\" (id INTEGER PRIMARY KEY AUTOINCREMENT, _owner TEXT NOT NULL, created_at INTEGER NOT NULL)"
        ))
        .map_err(text)?;
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info(\"{name}\")"))
            .map_err(text)?;
        let have: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .and_then(Iterator::collect)
            .map_err(text)?;
        for field in table.fields.keys() {
            if !have.iter().any(|column| column.eq_ignore_ascii_case(field)) {
                conn.execute_batch(&format!("ALTER TABLE \"{name}\" ADD COLUMN \"{field}\""))
                    .map_err(text)?;
            }
        }
    }
    Ok(())
}

fn to_sql(field: &str, spec: &str, value: &Value) -> Result<Sql, String> {
    let (kind, optional) = field_type(spec).ok_or("bad field type")?;
    if value.is_null() {
        return if optional {
            Ok(Sql::Null)
        } else {
            Err(format!("`{field}` is required"))
        };
    }
    let wrong = || format!("`{field}` must be a {}", spec.trim_end_matches('?'));
    Ok(match kind {
        FieldType::String => Sql::Text(value.as_str().ok_or_else(wrong)?.to_string()),
        FieldType::Integer => Sql::Integer(
            value
                .as_i64()
                // JavaScript has one number type, so 3.0 arrives as a float.
                .or_else(|| {
                    value
                        .as_f64()
                        .filter(|n| n.fract() == 0.0 && n.abs() < 9e15)
                        .map(|n| n as i64)
                })
                .ok_or_else(wrong)?,
        ),
        FieldType::Number => Sql::Real(value.as_f64().ok_or_else(wrong)?),
        FieldType::Boolean => Sql::Integer(value.as_bool().ok_or_else(wrong)? as i64),
        FieldType::Json => Sql::Text(value.to_string()),
    })
}

fn from_sql(spec: Option<&str>, value: Sql) -> Value {
    let kind = spec.and_then(field_type).map(|(kind, _)| kind);
    match value {
        Sql::Text(text) if kind == Some(FieldType::Json) => {
            serde_json::from_str(&text).unwrap_or(Value::Null)
        }
        Sql::Text(text) => json!(text),
        Sql::Integer(n) if kind == Some(FieldType::Boolean) => json!(n != 0),
        Sql::Integer(n) => json!(n),
        Sql::Real(n) => json!(n),
        Sql::Null | Sql::Blob(_) => Value::Null,
    }
}

/// A field that may be read or filtered on, spelled as the manifest does.
fn column<'a>(table: &'a Table, name: &'a str) -> Result<(&'a str, &'a str), String> {
    match name {
        "id" | "created_at" => Ok((name, "integer")),
        _ => table
            .fields
            .get_key_value(name)
            .map(|(name, spec)| (name.as_str(), spec.as_str()))
            .ok_or_else(|| format!("no field `{name}` in this table")),
    }
}

/// `where` as equality on each named field.
fn filter(table: &Table, query: &Value, params: &mut Vec<Sql>) -> Result<String, String> {
    let mut sql = String::new();
    if let Some(conditions) = query.get("where").filter(|v| !v.is_null()) {
        for (name, value) in conditions.as_object().ok_or("`where` must be an object")? {
            let (name, spec) = column(table, name)?;
            if value.is_null() {
                sql.push_str(&format!(" AND \"{name}\" IS NULL"));
            } else {
                params.push(to_sql(name, spec, value)?);
                sql.push_str(&format!(" AND \"{name}\" = ?{}", params.len()));
            }
        }
    }
    Ok(sql)
}

fn row_values(table: &Table, message: &Value, all: bool) -> Result<Vec<(String, Sql)>, String> {
    let row = message["row"]
        .as_object()
        .ok_or("a row must be an object")?;
    if let Some(unknown) = row.keys().find(|key| !table.fields.contains_key(*key)) {
        return Err(format!("no field `{unknown}` in this table"));
    }
    let mut values = Vec::new();
    for (field, spec) in &table.fields {
        match row.get(field) {
            Some(value) => values.push((field.clone(), to_sql(field, spec, value)?)),
            None if all && !spec.ends_with('?') => return Err(format!("`{field}` is required")),
            None => {}
        }
    }
    Ok(values)
}

pub fn is_write(op: &str) -> bool {
    matches!(op, "insert" | "update" | "remove")
}

/// Who a table operation is for, and how far they reach in that table.
pub struct Who<'a> {
    pub id: &'a str,
    pub grant: Grant,
    /// The owner's rows up to this id are not shown to them.
    pub hidden: i64,
}

impl Who<'_> {
    pub const OWNER: Who<'static> = Who {
        id: "owner",
        grant: Grant::ALL,
        hidden: 0,
    };

    /// Narrow a statement to the rows this person may touch.
    fn reachable(&self, reach: Reach, params: &mut Vec<Sql>) -> Result<String, String> {
        match reach {
            Reach::All if self.hidden > 0 => {
                params.push(Sql::Integer(self.hidden));
                let hidden = params.len();
                Ok(format!(" AND (_owner != 'owner' OR id > ?{hidden})"))
            }
            Reach::All => Ok(String::new()),
            Reach::Own => {
                params.push(Sql::Text(self.id.to_string()));
                Ok(format!(" AND _owner = ?{}", params.len()))
            }
            Reach::None => Err("your role can't do this".into()),
        }
    }
}

/// How many rows the owner added, up to an id, and the last of them.
pub fn owner_rows(conn: &Connection, table: &str, up_to: i64) -> Result<(i64, i64), String> {
    conn.query_row(
        &format!("SELECT count(*), coalesce(max(id), 0) FROM \"{table}\" WHERE _owner = 'owner' AND id <= ?1"),
        [up_to],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .map_err(text)
}

/// Who added each of these rows. For Agents, so they know whose words they read.
pub fn owners(conn: &Connection, table: &str, ids: &[i64]) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT _owner FROM \"{table}\" WHERE id = ?1"))
        .map_err(text)?;
    ids.iter()
        .map(|id| stmt.query_row([id], |row| row.get(0)).map_err(text))
        .collect()
}

/// Run one table operation: `{op, table, query?, id?, row?}`, as `who`.
pub fn run(
    conn: &Connection,
    manifest: &Manifest,
    who: &Who,
    message: &Value,
) -> Result<Value, String> {
    let name = message["table"]
        .as_str()
        .ok_or("a table name is required")?;
    let (name, table) = manifest
        .tables
        .get_key_value(name)
        .ok_or_else(|| format!("no table `{name}` in app.json"))?;
    let id = || {
        message["id"]
            .as_i64()
            .ok_or("an id is required".to_string())
    };
    match message["op"].as_str().unwrap_or("") {
        "count" => {
            let mut params = Vec::new();
            let filter = filter(table, &message["query"], &mut params)?
                + &who.reachable(who.grant.read, &mut params)?;
            conn.query_row(
                &format!("SELECT count(*) FROM \"{name}\" WHERE 1 = 1{filter}"),
                params_from_iter(params),
                |row| row.get::<_, i64>(0),
            )
            .map(|n| json!(n))
            .map_err(text)
        }
        "all" => {
            let query = &message["query"];
            let mut params = Vec::new();
            let filter =
                filter(table, query, &mut params)? + &who.reachable(who.grant.read, &mut params)?;
            let order = match query["orderBy"].as_str() {
                Some(field) => column(table, field)?.0,
                None => "id",
            };
            let direction = if query["desc"] == true { "DESC" } else { "ASC" };
            let limit = query["limit"].as_u64().unwrap_or(ROWS_MAX).min(ROWS_MAX);
            let offset = query["offset"].as_u64().unwrap_or(0).min(i64::MAX as u64);
            let fields: Vec<&str> = ["id", "created_at"]
                .into_iter()
                .chain(table.fields.keys().map(String::as_str))
                .collect();
            let columns: Vec<String> = fields.iter().map(|field| format!("\"{field}\"")).collect();
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT {} FROM \"{name}\" WHERE 1 = 1{filter} ORDER BY \"{order}\" {direction}, id {direction} LIMIT {limit} OFFSET {offset}",
                    columns.join(", ")
                ))
                .map_err(text)?;
            let rows = stmt
                .query_map(params_from_iter(params), |row| {
                    let mut object = Map::new();
                    for (index, field) in fields.iter().enumerate() {
                        let spec = table.fields.get(*field).map(String::as_str);
                        object.insert(field.to_string(), from_sql(spec, row.get(index)?));
                    }
                    Ok(Value::Object(object))
                })
                .and_then(Iterator::collect)
                .map_err(text)?;
            Ok(Value::Array(rows))
        }
        "insert" => {
            if who.grant.write == Reach::None {
                return Err("your role can't do this".into());
            }
            let values = row_values(table, message, true)?;
            let mut params = vec![
                Sql::Text(who.id.to_string()),
                Sql::Integer(chrono::Utc::now().timestamp_millis()),
            ];
            let (mut columns, mut marks) = (String::new(), String::new());
            for (field, value) in values {
                params.push(value);
                columns.push_str(&format!(", \"{field}\""));
                marks.push_str(&format!(", ?{}", params.len()));
            }
            conn.execute(
                &format!(
                    "INSERT INTO \"{name}\" (_owner, created_at{columns}) VALUES (?1, ?2{marks})"
                ),
                params_from_iter(params),
            )
            .map_err(text)?;
            Ok(json!(conn.last_insert_rowid()))
        }
        "update" => {
            let mut params = vec![Sql::Integer(id()?)];
            let mut sets = Vec::new();
            for (field, value) in row_values(table, message, false)? {
                params.push(value);
                sets.push(format!("\"{field}\" = ?{}", params.len()));
            }
            if sets.is_empty() {
                return Err("nothing to change".into());
            }
            let mine = who.reachable(who.grant.write, &mut params)?;
            conn.execute(
                &format!(
                    "UPDATE \"{name}\" SET {} WHERE id = ?1{mine}",
                    sets.join(", ")
                ),
                params_from_iter(params),
            )
            .map(|n| json!(n))
            .map_err(text)
        }
        "remove" => {
            let mut params = vec![Sql::Integer(id()?)];
            let mine = who.reachable(who.grant.write, &mut params)?;
            conn.execute(
                &format!("DELETE FROM \"{name}\" WHERE id = ?1{mine}"),
                params_from_iter(params),
            )
            .map(|n| json!(n))
            .map_err(text)
        }
        other => Err(format!("unknown operation `{other}`")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (Connection, Manifest) {
        let manifest = super::super::manifest::parse(
            r#"{"name":"t","tables":{"items":{"fields":{"title":"string","done":"boolean","tags":"json?","price":"number?","n":"integer?"}}}}"#,
        )
        .unwrap();
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn, &manifest).unwrap();
        (conn, manifest)
    }

    fn call(conn: &Connection, m: &Manifest, message: Value) -> Result<Value, String> {
        run(conn, m, &Who::OWNER, &message)
    }

    #[test]
    fn rows_keep_their_types() {
        let (conn, m) = setup();
        let row =
            json!({"title":"'); DROP TABLE items;--","done":true,"tags":["a"],"price":1.5,"n":3.0});
        assert_eq!(
            call(&conn, &m, json!({"op":"insert","table":"items","row":row})),
            Ok(json!(1))
        );
        let rows = call(
            &conn,
            &m,
            json!({"op":"all","table":"items","query":{"where":{"done":true}}}),
        )
        .unwrap();
        assert_eq!(rows[0]["title"], "'); DROP TABLE items;--");
        assert_eq!(rows[0]["done"], true);
        assert_eq!(rows[0]["tags"], json!(["a"]));
        assert_eq!(rows[0]["n"], 3);
        assert!(rows[0].get("_owner").is_none());
    }

    #[test]
    fn a_role_reaches_only_its_rows() {
        let (conn, m) = setup();
        let run = |who: &str, grant: &str, message: Value| {
            let grant = Grant::parse(grant).unwrap_or_default();
            let who = Who {
                id: who,
                grant,
                hidden: 0,
            };
            run(&conn, &m, &who, &message)
        };
        let add =
            |title: &str| json!({"op":"insert","table":"items","row":{"title":title,"done":false}});
        assert_eq!(run("ann", "write:own", add("a")), Ok(json!(1)));
        assert_eq!(run("bob", "write:own", add("b")), Ok(json!(2)));
        assert!(run("bob", "read:all", add("c")).is_err());
        let all = json!({"op":"all","table":"items","query":{"where":{"done":false}}});
        let count = json!({"op":"count","table":"items"});
        assert_eq!(
            run("ann", "read:own", all.clone())
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(run("ann", "read:own", count.clone()), Ok(json!(1)));
        assert_eq!(
            run("ann", "read:all, write:own", count.clone()),
            Ok(json!(2))
        );
        assert!(run("ann", "", count).is_err() && run("ann", "", all).is_err());
        let change = |id: i64| json!({"op":"update","table":"items","id":id,"row":{"title":"x"}});
        let remove = |id: i64| json!({"op":"remove","table":"items","id":id});
        assert_eq!(run("ann", "read:all, write:own", change(2)), Ok(json!(0)));
        assert_eq!(run("ann", "read:all, write:own", remove(2)), Ok(json!(0)));
        assert_eq!(run("ann", "write:own", change(1)), Ok(json!(1)));
        assert!(run("ann", "read:all", remove(1)).is_err());
        assert_eq!(run("cat", "write:all", remove(2)), Ok(json!(1)));
        // What the owner had before sharing stays theirs, whatever the role.
        for title in ["mine", "later"] {
            super::run(&conn, &m, &Who::OWNER, &add(title)).unwrap();
        }
        assert_eq!(owner_rows(&conn, "items", 3), Ok((1, 3)));
        let guest = Who {
            id: "ann",
            grant: Grant::ALL,
            hidden: 3,
        };
        let seen = |message: Value| super::run(&conn, &m, &guest, &message);
        assert_eq!(seen(json!({"op":"count","table":"items"})), Ok(json!(2)));
        assert_eq!(seen(remove(3)), Ok(json!(0)));
        assert_eq!(seen(change(3)), Ok(json!(0)));
        assert_eq!(seen(change(4)), Ok(json!(1)));
        assert_eq!(owners(&conn, "items", &[1]), Ok(vec!["ann".to_string()]));
    }

    #[test]
    fn only_declared_names_reach_sql() {
        let (conn, m) = setup();
        for message in [
            json!({"op":"all","table":"sqlite_master"}),
            json!({"op":"all","table":"items\" --"}),
            json!({"op":"all","table":"items","query":{"orderBy":"id; DROP TABLE items"}}),
            json!({"op":"all","table":"items","query":{"where":{"_owner":"x"}}}),
            json!({"op":"insert","table":"items","row":{"title":"a","done":false,"_owner":"x"}}),
            json!({"op":"insert","table":"items","row":{"title":"a"}}),
            json!({"op":"insert","table":"items","row":{"title":1,"done":false}}),
            json!({"op":"update","table":"items","id":1,"row":{"title\" = 'x' --":"y"}}),
            json!({"op":"exec","table":"items"}),
        ] {
            assert!(call(&conn, &m, message.clone()).is_err(), "{message}");
        }
    }

    #[test]
    fn a_new_field_is_added_and_an_old_one_is_kept() {
        let (conn, m) = setup();
        call(
            &conn,
            &m,
            json!({"op":"insert","table":"items","row":{"title":"a","done":false}}),
        )
        .unwrap();
        let next = super::super::manifest::parse(
            r#"{"name":"t","tables":{"items":{"fields":{"title":"string","note":"string?"}}}}"#,
        )
        .unwrap();
        migrate(&conn, &next).unwrap();
        let rows = call(&conn, &next, json!({"op":"all","table":"items"})).unwrap();
        assert_eq!(rows[0]["note"], Value::Null);
        // Back to the older code: its field is still there.
        migrate(&conn, &m).unwrap();
        assert_eq!(
            call(&conn, &m, json!({"op":"all","table":"items"})).unwrap()[0]["done"],
            false
        );
    }
}
