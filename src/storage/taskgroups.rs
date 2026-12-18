use chrono::{DateTime, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;

/// System group IDs (auto-created, cannot be deleted/renamed)
pub const MAIN_GROUP_ID: &str = "_main";
pub const LOCAL_GROUP_ID: &str = "_local";
pub const POSITION_STEP: u32 = 1_000;

fn system_group_name(group_id: &str) -> &'static str {
    if group_id == LOCAL_GROUP_ID {
        "Local"
    } else {
        "Main"
    }
}

/// TaskSlot: binds a Task to a position in a TaskGroup
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskSlot {
    /// Sparse sort rank. Radio derives its 1-based slot number from sorted order.
    pub position: u32,
    /// Project hash
    pub project_id: String,
    /// Task ID
    pub task_id: String,
    /// Target chat ID (None = auto-select)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_chat_id: Option<String>,
}

/// TaskGroup: a group of tasks (frequency band for walkie-talkie)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskGroup {
    /// UUID
    pub id: String,
    /// Group name
    pub name: String,
    /// Optional color
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Task slots
    #[serde(default)]
    pub slots: Vec<TaskSlot>,
    /// Creation time
    pub created_at: DateTime<Utc>,
}

/// TOML wrapper struct (kept for migration backward compat)
#[allow(dead_code)]
#[derive(Debug, Default, Serialize, Deserialize)]
struct TaskGroupsFile {
    #[serde(default)]
    groups: Vec<TaskGroup>,
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/// Load slots for a given group, ordered by position. Caller must hold the DB lock.
fn load_slots_for_group(conn: &rusqlite::Connection, group_id: &str) -> Result<Vec<TaskSlot>> {
    let mut stmt = conn.prepare(
        "SELECT position, project_id, task_id, target_chat_id \
         FROM task_group_slots WHERE group_id = ?1 ORDER BY position",
    )?;
    let rows = stmt.query_map(params![group_id], |row| {
        Ok(TaskSlot {
            position: row.get::<_, i64>(0)? as u32,
            project_id: row.get(1)?,
            task_id: row.get(2)?,
            target_chat_id: row.get(3)?,
        })
    })?;
    let mut slots = Vec::new();
    for r in rows {
        slots.push(r?);
    }
    Ok(slots)
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Load all task groups from SQLite. Returns empty vec if no groups exist.
pub fn load_groups() -> Result<Vec<TaskGroup>> {
    let conn = crate::storage::database::connection();
    let mut stmt =
        conn.prepare("SELECT id, name, color, created_at FROM task_groups ORDER BY created_at")?;
    let group_rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, String>(3)?,
        ))
    })?;

    let mut groups = Vec::new();
    for r in group_rows {
        let (id, name, color, created_at_str) = r?;
        let created_at = DateTime::parse_from_rfc3339(&created_at_str)
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or_else(|_| Utc::now());
        let slots = load_slots_for_group(&conn, &id)?;
        groups.push(TaskGroup {
            id,
            name,
            color,
            slots,
            created_at,
        });
    }
    Ok(groups)
}

/// Save task groups to SQLite (internal). Replaces all groups and slots within a transaction.
fn save_groups(groups: &[TaskGroup]) -> Result<()> {
    let conn = crate::storage::database::connection();
    save_groups_with_conn(&conn, groups)
}

/// Save with an existing connection (avoids double-locking).
fn save_groups_with_conn(conn: &rusqlite::Connection, groups: &[TaskGroup]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;

    // CASCADE will delete all slots when groups are deleted
    tx.execute("DELETE FROM task_groups", [])?;

    for group in groups {
        let created_at_str = group.created_at.to_rfc3339();
        tx.execute(
            "INSERT INTO task_groups (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![group.id, group.name, group.color, created_at_str],
        )?;
        for slot in &group.slots {
            tx.execute(
                "INSERT INTO task_group_slots (group_id, position, project_id, task_id, target_chat_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    group.id,
                    slot.position as i64,
                    slot.project_id,
                    slot.task_id,
                    slot.target_chat_id
                ],
            )?;
        }
    }

    tx.commit()?;
    Ok(())
}

/// Ensure _main and _local system groups exist, and auto-assign unassigned tasks.
/// Called on startup and can be called periodically.
pub fn ensure_system_groups() -> Result<()> {
    let mut groups = load_groups()?;
    let mut changed = false;

    let has_main = groups.iter().any(|g| g.id == MAIN_GROUP_ID);
    let has_local = groups.iter().any(|g| g.id == LOCAL_GROUP_ID);

    if !has_main {
        groups.insert(
            0,
            TaskGroup {
                id: MAIN_GROUP_ID.to_string(),
                name: "Main".to_string(),
                color: None,
                slots: Vec::new(),
                created_at: Utc::now(),
            },
        );
        changed = true;
    }
    if !has_local {
        groups.push(TaskGroup {
            id: LOCAL_GROUP_ID.to_string(),
            name: "Local".to_string(),
            color: None,
            slots: Vec::new(),
            created_at: Utc::now(),
        });
        changed = true;
    }

    // Auto-assign unassigned tasks to _main / _local
    let project_ids = crate::storage::workspace::load_project_hashes().unwrap_or_default();

    // Collect all assigned (project_id, task_id)
    let mut assigned: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    for g in &groups {
        for s in &g.slots {
            assigned.insert((s.project_id.clone(), s.task_id.clone()));
        }
    }

    let mut main_max = groups
        .iter()
        .find(|g| g.id == MAIN_GROUP_ID)
        .map(|g| g.slots.iter().map(|s| s.position).max().unwrap_or(0))
        .unwrap_or(0);
    let mut local_max = groups
        .iter()
        .find(|g| g.id == LOCAL_GROUP_ID)
        .map(|g| g.slots.iter().map(|s| s.position).max().unwrap_or(0))
        .unwrap_or(0);

    for project_id in project_ids {
        let tasks = crate::storage::tasks::load_tasks(&project_id).unwrap_or_default();

        for task in &tasks {
            let key = (project_id.clone(), task.id.clone());
            if assigned.contains(&key) {
                continue;
            }
            assigned.insert(key);
            changed = true;

            let is_local = task.id == "_local";
            let target_id = if is_local {
                LOCAL_GROUP_ID
            } else {
                MAIN_GROUP_ID
            };
            let pos = if is_local {
                local_max = local_max.saturating_add(POSITION_STEP);
                local_max
            } else {
                main_max = main_max.saturating_add(POSITION_STEP);
                main_max
            };

            if let Some(g) = groups.iter_mut().find(|g| g.id == target_id) {
                g.slots.push(TaskSlot {
                    position: pos,
                    project_id: project_id.clone(),
                    task_id: task.id.clone(),
                    target_chat_id: None,
                });
            }
        }
    }

    // Remove slots whose task no longer exists (archived/deleted)
    let mut task_cache: std::collections::HashMap<String, Vec<crate::storage::tasks::Task>> =
        std::collections::HashMap::new();
    for g in &mut groups {
        let before = g.slots.len();
        g.slots.retain(|s| {
            let tasks = task_cache.entry(s.project_id.clone()).or_insert_with(|| {
                crate::storage::tasks::load_tasks(&s.project_id).unwrap_or_default()
            });
            tasks.iter().any(|t| t.id == s.task_id)
        });
        if g.slots.len() < before {
            changed = true;
        }
        // Deduplicate within the same group
        let before2 = g.slots.len();
        let mut seen_in_group: std::collections::HashSet<(String, String)> =
            std::collections::HashSet::new();
        g.slots
            .retain(|s| seen_in_group.insert((s.project_id.clone(), s.task_id.clone())));
        if g.slots.len() < before2 {
            changed = true;
        }
    }

    // Deduplicate: remove slots where (project_id, task_id) appears in multiple groups
    // Keep the first occurrence (by group order: _main, custom, _local)
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    for g in &mut groups {
        let before = g.slots.len();
        g.slots
            .retain(|s| seen.insert((s.project_id.clone(), s.task_id.clone())));
        if g.slots.len() < before {
            changed = true;
        }
    }

    if changed {
        save_groups(&groups)?;
    }
    Ok(())
}

/// Ensure one active task has a slot without rewriting every task group.
///
/// Project registration creates the Local Task and its group membership in
/// separate storage operations.  Keeping this helper narrow makes that second
/// operation reliable and idempotent, while preserving an explicit custom
/// group assignment if one already exists.
pub fn ensure_task_assignment(project_id: &str, task_id: &str, is_local: bool) -> Result<bool> {
    let conn = crate::storage::database::connection();
    let tx = conn.unchecked_transaction()?;
    let changed = ensure_task_assignment_on(&tx, project_id, task_id, is_local)?;
    tx.commit()?;
    Ok(changed)
}

pub(crate) fn ensure_task_assignment_on(
    conn: &rusqlite::Connection,
    project_id: &str,
    task_id: &str,
    is_local: bool,
) -> Result<bool> {
    let target_group_id = if is_local {
        LOCAL_GROUP_ID
    } else {
        MAIN_GROUP_ID
    };

    conn.execute(
        "INSERT OR IGNORE INTO task_groups (id, name, color, created_at) VALUES (?1, ?2, NULL, ?3)",
        params![
            target_group_id,
            system_group_name(target_group_id),
            Utc::now().to_rfc3339()
        ],
    )?;

    let already_assigned: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_group_slots WHERE project_id = ?1 AND task_id = ?2)",
        params![project_id, task_id],
        |row| row.get(0),
    )?;
    if already_assigned {
        return Ok(false);
    }

    let next_position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), 0) + ?2 FROM task_group_slots WHERE group_id = ?1",
        params![target_group_id, POSITION_STEP as i64],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO task_group_slots (group_id, position, project_id, task_id, target_chat_id) \
         VALUES (?1, ?2, ?3, ?4, NULL)",
        params![target_group_id, next_position, project_id, task_id],
    )?;
    Ok(true)
}

/// Remove a task from all groups (called when task is archived/deleted).
/// Returns true if any slot was removed.
pub fn remove_task_from_all_groups(project_id: &str, task_id: &str) -> bool {
    let conn = crate::storage::database::connection();

    let result: Result<bool> = (|| {
        let tx = conn.unchecked_transaction()?;

        // Find affected groups
        let affected_groups: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT DISTINCT group_id FROM task_group_slots \
                 WHERE project_id = ?1 AND task_id = ?2",
            )?;
            let rows =
                stmt.query_map(params![project_id, task_id], |row| row.get::<_, String>(0))?;
            rows.filter_map(|r| r.ok()).collect()
        };

        if affected_groups.is_empty() {
            return Ok(false);
        }

        // Delete the slots
        let deleted = tx.execute(
            "DELETE FROM task_group_slots WHERE project_id = ?1 AND task_id = ?2",
            params![project_id, task_id],
        )?;

        tx.commit()?;
        Ok(deleted > 0)
    })();

    result.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Shared with other test modules that touch the DB;
    // see `crate::storage::database::test_lock` for rationale.
    use crate::storage::database::test_lock as FILE_LOCK_FN;

    /// RAII guard that overrides HOME to a temp dir so tests don't pollute
    /// the user's real `~/.grove/grove.db`.
    struct HomeGuard {
        prev: String,
        temp: std::path::PathBuf,
    }
    impl Drop for HomeGuard {
        fn drop(&mut self) {
            std::env::set_var("HOME", &self.prev);
            let _ = std::fs::remove_dir_all(&self.temp);
        }
    }
    fn sandbox_home() -> HomeGuard {
        let prev = std::env::var("HOME").unwrap_or_default();
        let temp = std::env::temp_dir().join(format!(
            "grove-taskgroups-storage-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&temp).unwrap();
        std::env::set_var("HOME", &temp);
        HomeGuard { prev, temp }
    }

    #[test]
    fn test_slot_sorting() {
        let _lock = FILE_LOCK_FN().blocking_lock();
        let _home = sandbox_home();

        // Save slots in reverse order: 5, 3, 1, 9, 2
        let slots = [5, 3, 1, 9, 2]
            .into_iter()
            .map(|pos| TaskSlot {
                position: pos,
                project_id: format!("proj_{pos}"),
                task_id: format!("task_{pos}"),
                target_chat_id: None,
            })
            .collect();
        save_groups(&[TaskGroup {
            id: "test_slot_sort".to_string(),
            name: "Sort".to_string(),
            color: None,
            slots,
            created_at: Utc::now(),
        }])
        .unwrap();

        // Load and verify slots are sorted by position
        let groups = load_groups().unwrap();
        let group = groups.iter().find(|g| g.id == "test_slot_sort").unwrap();
        let positions: Vec<u32> = group.slots.iter().map(|s| s.position).collect();
        assert_eq!(positions, vec![1, 2, 3, 5, 9]);
    }

    #[test]
    fn test_ensure_task_assignment_repairs_missing_local_slot() {
        let _lock = FILE_LOCK_FN().blocking_lock();
        let home = sandbox_home();
        let project_path = home.temp.join("repair-project");
        std::fs::create_dir_all(&project_path).unwrap();
        let project_path = project_path.to_string_lossy().to_string();

        crate::storage::workspace::add_project("repair-project", &project_path).unwrap();
        let registered = crate::storage::workspace::load_projects()
            .unwrap()
            .into_iter()
            .find(|project| project.name == "repair-project")
            .unwrap();
        let project_id = crate::storage::workspace::project_hash(&registered.path);

        // Repo registration itself establishes the Local membership; startup
        // repair is only for historical or interrupted registrations.
        let groups = load_groups().unwrap();
        let local = groups.iter().find(|g| g.id == LOCAL_GROUP_ID).unwrap();
        assert!(local.slots.iter().any(|slot| {
            slot.project_id == project_id && slot.task_id == crate::storage::tasks::LOCAL_TASK_ID
        }));

        {
            let conn = crate::storage::database::connection();
            conn.execute(
                "DELETE FROM task_group_slots WHERE project_id = ?1 AND task_id = ?2",
                params![project_id, crate::storage::tasks::LOCAL_TASK_ID],
            )
            .unwrap();
        }

        ensure_system_groups().unwrap();

        let groups = load_groups().unwrap();
        let local = groups.iter().find(|g| g.id == LOCAL_GROUP_ID).unwrap();
        assert!(local.slots.iter().any(|slot| {
            slot.project_id == project_id && slot.task_id == crate::storage::tasks::LOCAL_TASK_ID
        }));
    }

    #[test]
    fn test_ensure_task_assignment_preserves_custom_group() {
        let _lock = FILE_LOCK_FN().blocking_lock();
        let _home = sandbox_home();
        ensure_system_groups().unwrap();
        // A custom group saved by an older Grove (the Blitz page could make them).
        let custom = TaskGroup {
            id: "custom-focused".to_string(),
            name: "Focused".to_string(),
            color: None,
            slots: vec![TaskSlot {
                position: 1,
                project_id: "project-a".to_string(),
                task_id: "_local".to_string(),
                target_chat_id: None,
            }],
            created_at: Utc::now(),
        };
        let mut groups = load_groups().unwrap();
        groups.push(custom.clone());
        save_groups(&groups).unwrap();

        assert!(!ensure_task_assignment("project-a", "_local", true).unwrap());
        let groups = load_groups().unwrap();
        assert_eq!(
            groups
                .iter()
                .flat_map(|group| group.slots.iter())
                .filter(|slot| slot.project_id == "project-a" && slot.task_id == "_local")
                .count(),
            1
        );
        assert!(groups
            .iter()
            .find(|group| group.id == custom.id)
            .unwrap()
            .slots
            .iter()
            .any(|slot| slot.project_id == "project-a" && slot.task_id == "_local"));
    }
}
