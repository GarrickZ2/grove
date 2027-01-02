//! SQLite database initialization and schema management
//!
//! Single database at `~/.grove/grove.db` with WAL mode.
//! All migrated storage modules share this connection.
//!
//! The connection tracks its file path and re-opens if `grove_dir()` changes
//! (happens when tests override `HOME`).

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::PathBuf;
use std::sync::Mutex;

use super::grove_dir;
use crate::error::{GroveError, Result};

pub const CURRENT_STORAGE_VERSION: &str = "2.8";

/// Database state: caches connection + its path so we can detect HOME changes.
struct DbState {
    path: PathBuf,
    conn: Connection,
}

static DB: Mutex<Option<DbState>> = Mutex::new(None);

/// The connection this thread uses. Tests that name their own folder have one
/// apart from the rest: otherwise a thread without a folder, such as a worker
/// or a test that takes no `test_lock()`, would close the database under them.
fn slot() -> &'static Mutex<Option<DbState>> {
    #[cfg(test)]
    {
        static ELSEWHERE: Mutex<Option<DbState>> = Mutex::new(None);
        if super::grove_dir_override().is_none() {
            return &ELSEWHERE;
        }
    }
    &DB
}

/// Process-wide lock for tests that touch the database or HOME env var.
///
/// Grove keeps a single global DB connection (`DB` above) whose target path is
/// derived from `grove_dir()` → `$HOME/.grove/grove.db`. Tests that override
/// HOME to sandbox writes race each other: thread A flips HOME to `/tmp/a`,
/// opens the DB there; thread B concurrently flips HOME to `/tmp/b` and
/// re-opens the global DB at the new path, invisibly hijacking A's writes.
///
/// All test modules that mutate HOME or call `connection()` must serialize
/// through this single shared mutex. Prior to consolidation each module had
/// its own local `FILE_LOCK`, which only serialized tests within the same
/// module — cross-module parallelism still produced flaky failures.
///
/// Returns a `&'static tokio::sync::Mutex<()>` so both sync and async tests
/// can serialize without holding a `std::sync::MutexGuard` across `.await`:
/// - sync `#[test]`: `let _l = test_lock().blocking_lock();`
/// - async `#[tokio::test]`: `let _l = test_lock().lock().await;`
#[cfg(test)]
pub(crate) fn test_lock() -> &'static tokio::sync::Mutex<()> {
    static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    &TEST_LOCK
}

/// A guard that holds the DB mutex and exposes `&Connection`.
/// Callers get this from `connection()` and use it like `&Connection` via `Deref`.
pub struct DbGuard(std::sync::MutexGuard<'static, Option<DbState>>);

impl std::ops::Deref for DbGuard {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.0.as_ref().unwrap().conn
    }
}

/// Get the global database connection for callers that require initialized storage.
/// Fallible storage operations should use `try_connection()` to report open errors.
pub fn connection() -> DbGuard {
    try_connection().unwrap_or_else(|error| panic!("{error}"))
}

/// Get the global database connection, returning initialization errors to the caller.
///
/// If `grove_dir()` changed since last call (e.g. test overriding HOME),
/// the connection is transparently re-opened at the new path.
pub fn try_connection() -> Result<DbGuard> {
    let mut guard = slot()
        .lock()
        .map_err(|_| GroveError::storage("Database connection lock is poisoned"))?;
    let expected = grove_dir().join("grove.db");

    let needs_open = match &*guard {
        Some(state) => state.path != expected,
        None => true,
    };

    if needs_open {
        let conn = open_at(&expected).map_err(|error| {
            let permission_error = match &error {
                GroveError::Io(error) => error.kind() == std::io::ErrorKind::PermissionDenied,
                GroveError::Sqlite(error) => matches!(
                    error.sqlite_error_code(),
                    Some(rusqlite::ErrorCode::ReadOnly | rusqlite::ErrorCode::PermissionDenied)
                ),
                _ => false,
            };
            let hint = if permission_error {
                " Check write access to the database file and its parent directory (including SQLite WAL/SHM files), and whether the filesystem or execution environment is read-only."
            } else {
                ""
            };
            GroveError::storage(format!(
                "Failed to open {}: {error}.{hint}",
                expected.display()
            ))
        })?;
        *guard = Some(DbState {
            path: expected,
            conn,
        });
    }

    Ok(DbGuard(guard))
}

/// Open (or create) the database at a specific path and apply schema
fn open_at(db_path: &std::path::Path) -> Result<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(db_path)?;

    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         PRAGMA busy_timeout=5000;",
    )?;

    create_schema(&conn)?;
    // `_memory` is a TaskChat storage namespace, not a Task entity. Remove
    // rows created by the short-lived implementation that persisted it in
    // `tasks`; Chat/session rows remain intact because they are independent.
    conn.execute(
        "DELETE FROM tasks WHERE id = ?1",
        rusqlite::params![super::tasks::MEMORY_TASK_ID],
    )?;
    Ok(conn)
}

/// Create all tables if they don't exist
pub(crate) fn create_schema(conn: &Connection) -> Result<()> {
    let had_inbox: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'inbox_notifications')",
        [],
        |row| row.get(0),
    )?;
    // Dev-only schema reset for automation_runs. The table evolved during
    // development (started_at/finished_at → triggered_at/queued_at/completed_at
    // + several new columns) and the new CREATE INDEX references columns the
    // old schema doesn't have. CREATE TABLE IF NOT EXISTS won't update an
    // existing table, so we detect the legacy-only `finished_at` column and
    // drop the table here. The current schema also has `started_at`, so that
    // column cannot safely distinguish the two versions.
    // — automation_runs is dev-time history, no migration owed. Remove this
    // block once the new schema has shipped to users.
    let has_legacy_automation_runs: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('automation_runs') WHERE name = 'finished_at'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if has_legacy_automation_runs {
        conn.execute_batch("DROP TABLE IF EXISTS automation_runs;")?;
        eprintln!("[automation] dropped legacy automation_runs (dev-phase schema reset)");
    }

    conn.execute_batch(
        "
        -- Each listening server has an authorization generation. Changing its
        -- password deletes the previous generation instead of resurrecting it.
        CREATE TABLE IF NOT EXISTS auth_servers (
            id             TEXT PRIMARY KEY,
            password_scope TEXT NOT NULL,
            scope          TEXT NOT NULL
        );

        -- Grove MCP: apps that registered over OAuth, and the ones the user
        -- approved (one access token each, stored as its SHA-256).
        CREATE TABLE IF NOT EXISTS grove_mcp_clients (
            client_id     TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            redirect_uris TEXT NOT NULL,
            created_at    INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS grove_mcp_connections (
            id           TEXT PRIMARY KEY,
            client_id    TEXT NOT NULL,
            name         TEXT NOT NULL,
            token_hash   TEXT NOT NULL UNIQUE,
            created_at   INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL
        );

        -- expires_at is retained for compatibility with the development schema;
        -- new authorizations use 0 and have no time-based expiration.
        CREATE TABLE IF NOT EXISTS auth_devices (
            scope        TEXT NOT NULL,
            id           TEXT NOT NULL,
            name         TEXT NOT NULL,
            client       TEXT NOT NULL,
            trusted      INTEGER NOT NULL,
            created_at   INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL,
            expires_at   INTEGER NOT NULL,
            token_hash   TEXT,
            browser_id   TEXT,
            PRIMARY KEY (scope, id)
        );

        -- Projects
        CREATE TABLE IF NOT EXISTS projects (
            hash         TEXT PRIMARY KEY,
            name         TEXT NOT NULL,
            path         TEXT NOT NULL UNIQUE,
            is_git_repo  INTEGER NOT NULL DEFAULT 1,
            added_at     TEXT NOT NULL,
            project_type TEXT NOT NULL DEFAULT 'repo',
            archived     INTEGER NOT NULL DEFAULT 0
        );

        -- Tasks (active + archived, unified)
        CREATE TABLE IF NOT EXISTS tasks (
            project        TEXT    NOT NULL,
            id             TEXT    NOT NULL,
            name           TEXT    NOT NULL,
            branch         TEXT    NOT NULL,
            target         TEXT    NOT NULL,
            worktree_path  TEXT    NOT NULL,
            initial_commit TEXT,
            created_at     TEXT    NOT NULL,
            updated_at     TEXT    NOT NULL,
            status         TEXT    NOT NULL DEFAULT 'active',
            multiplexer    TEXT    NOT NULL DEFAULT 'tmux',
            session_name   TEXT    NOT NULL DEFAULT '',
            created_by     TEXT    NOT NULL DEFAULT '',
            archived_at    TEXT,
            is_local       INTEGER NOT NULL DEFAULT 0,
            -- diff snapshot taken at archive time; 0 for active tasks
            code_additions INTEGER NOT NULL DEFAULT 0,
            code_deletions INTEGER NOT NULL DEFAULT 0,
            files_changed  INTEGER NOT NULL DEFAULT 0,
            -- user-defined sidebar order (ascending); NULL until placed
            sort_position  INTEGER,
            PRIMARY KEY (project, id)
        );

        -- Hot path: load_tasks() / load_archived_tasks() filter by
        -- (project, status) and ORDER BY updated_at DESC. The PK alone
        -- covers the project predicate but still scans archived rows
        -- inside one project; this index makes the status filter O(1)
        -- and the sort no-op.
        CREATE INDEX IF NOT EXISTS ix_tasks_project_status
            ON tasks (project, status, updated_at DESC);

        -- Task-level workspace links. We persist Grove project IDs rather than
        -- absolute paths; ACP lifecycle requests resolve the current path at
        -- connection time and expose it as `additionalDirectories`.
        CREATE TABLE IF NOT EXISTS task_linked_projects (
            project           TEXT    NOT NULL,
            task_id           TEXT    NOT NULL,
            linked_project_id TEXT    NOT NULL,
            position          INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (project, task_id, linked_project_id)
        );
        CREATE INDEX IF NOT EXISTS ix_task_linked_projects_task
            ON task_linked_projects (project, task_id, position);

        -- Project-level default linked Projects. A new user-created Task copies
        -- this set into task_linked_projects once at creation; afterwards the
        -- two sets are independent (no live inheritance).
        CREATE TABLE IF NOT EXISTS project_linked_projects (
            project           TEXT    NOT NULL,
            linked_project_id TEXT    NOT NULL,
            position          INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (project, linked_project_id)
        );

        -- Task Groups
        CREATE TABLE IF NOT EXISTS task_groups (
            id         TEXT PRIMARY KEY,
            name       TEXT NOT NULL,
            color      TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS task_group_slots (
            group_id       TEXT NOT NULL REFERENCES task_groups(id) ON DELETE CASCADE,
            position       INTEGER NOT NULL,
            project_id     TEXT NOT NULL,
            task_id        TEXT NOT NULL,
            target_chat_id TEXT,
            PRIMARY KEY (group_id, position)
        );

        CREATE INDEX IF NOT EXISTS ix_task_group_slots_task
            ON task_group_slots (project_id, task_id);

        -- Hook notifications
        CREATE TABLE IF NOT EXISTS hook_notifications (
            project_key TEXT NOT NULL,
            task_id     TEXT NOT NULL,
            level       TEXT NOT NULL,
            timestamp   TEXT NOT NULL,
            message     TEXT,
            chat_id     TEXT,
            PRIMARY KEY (project_key, task_id)
        );

        CREATE INDEX IF NOT EXISTS ix_hook_notifications_timestamp
            ON hook_notifications (timestamp DESC);

        -- The notification inbox: the latest of each Session, or of a Task
        -- where no Session is named (chat_id ''). It took over from
        -- hook_notifications, which stays as it was for an older Grove
        -- running on the same folder.
        CREATE TABLE IF NOT EXISTS inbox_notifications (
            project_key TEXT NOT NULL,
            task_id     TEXT NOT NULL,
            chat_id     TEXT NOT NULL DEFAULT '',
            level       TEXT NOT NULL,
            kind        TEXT,
            timestamp   TEXT NOT NULL,
            message     TEXT,
            PRIMARY KEY (project_key, task_id, chat_id)
        );

        -- AI Providers
        CREATE TABLE IF NOT EXISTS ai_providers (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            provider_type TEXT NOT NULL,
            base_url      TEXT NOT NULL,
            api_key       TEXT NOT NULL,
            model         TEXT NOT NULL,
            status        TEXT NOT NULL DEFAULT 'draft'
        );

        -- Provider capability discovery is refreshed only by an explicit
        -- connection test. Settings pages read this cache and never call a
        -- third-party API merely because they were opened.
        CREATE TABLE IF NOT EXISTS ai_provider_capabilities (
            provider_id  TEXT PRIMARY KEY REFERENCES ai_providers(id) ON DELETE CASCADE,
            schema_json  TEXT NOT NULL,
            refreshed_at TEXT NOT NULL
        );

        -- What each provider offers (from its own model list) and what a test
        -- of a model found. Both are JSON; a model typed by hand has no info.
        CREATE TABLE IF NOT EXISTS ai_models (
            provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
            model_id    TEXT NOT NULL,
            info        TEXT,
            model_check TEXT,
            PRIMARY KEY (provider_id, model_id)
        );

        -- Agent Voice speaking profiles. Provider-specific voice settings stay
        -- in config_json so the shared Speak runtime does not depend on any
        -- one TTS vendor's schema.
        CREATE TABLE IF NOT EXISTS speaking_profiles (
            id                   TEXT PRIMARY KEY,
            name                 TEXT NOT NULL,
            provider_id          TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
            config_json          TEXT NOT NULL DEFAULT '{}',
            max_characters       INTEGER NOT NULL DEFAULT 280,
            max_duration_seconds INTEGER NOT NULL DEFAULT 30
        );

        -- Audio Config (global, single row)
        CREATE TABLE IF NOT EXISTS audio_config (
            id                  INTEGER PRIMARY KEY CHECK (id = 1),
            enabled             INTEGER NOT NULL DEFAULT 0,
            transcribe_provider TEXT NOT NULL DEFAULT '',
            toggle_shortcut     TEXT NOT NULL DEFAULT '',
            push_to_talk_key    TEXT NOT NULL DEFAULT '',
            max_duration        INTEGER NOT NULL DEFAULT 60,
            min_duration        INTEGER NOT NULL DEFAULT 2,
            revise_enabled      INTEGER NOT NULL DEFAULT 0,
            revise_provider     TEXT NOT NULL DEFAULT '',
            revise_prompt       TEXT NOT NULL DEFAULT '',
            preferred_languages TEXT NOT NULL DEFAULT '[]'
        );

        -- Audio Config (project-level)
        CREATE TABLE IF NOT EXISTS audio_config_project (
            project_hash  TEXT PRIMARY KEY,
            revise_prompt TEXT NOT NULL DEFAULT ''
        );

        -- Audio Terms (global + project-level)
        CREATE TABLE IF NOT EXISTS audio_terms (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            project_hash  TEXT,
            type          TEXT NOT NULL,
            from_term     TEXT,
            target_term   TEXT NOT NULL
        );

        -- Unique index using COALESCE so NULL columns are properly deduplicated
        CREATE UNIQUE INDEX IF NOT EXISTS ux_audio_terms_effective
            ON audio_terms (COALESCE(project_hash, ''), type, COALESCE(from_term, ''), target_term);

        -- Voice input: recent texts, and daily totals that outlive them
        CREATE TABLE IF NOT EXISTS transcripts (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            text        TEXT NOT NULL,
            app         TEXT NOT NULL DEFAULT '',
            duration_ms INTEGER NOT NULL DEFAULT 0,
            created_at  INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transcript_days (
            day         TEXT NOT NULL,
            app         TEXT NOT NULL DEFAULT '',
            words       INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            recordings  INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (day, app)
        );

        -- User keymap overrides (Command System)
        -- One row per (command, binding): a command may hold multiple bindings
        -- (VSCode/Zed style), so the primary key is composite (command_id,key).
        -- The static catalog lives in frontend code (src/keyboard/catalog/*.ts)
        -- — this table only stores deltas.
        CREATE TABLE IF NOT EXISTS keymap_overrides (
            command_id  TEXT NOT NULL,
            key         TEXT NOT NULL,
            when_ctx    TEXT NOT NULL DEFAULT '',
            scope       TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (command_id, key)
        );

        -- User keymap disabled commands (Command System)
        -- Disabling is independent of override — a user can disable a
        -- command without changing its key (and vice versa).
        CREATE TABLE IF NOT EXISTS keymap_disabled (
            command_id  TEXT PRIMARY KEY
        );

        -- Skill Agents
        CREATE TABLE IF NOT EXISTS skill_agents (
            id                 TEXT PRIMARY KEY,
            display_name       TEXT NOT NULL,
            global_skills_dir  TEXT NOT NULL,
            project_skills_dir TEXT NOT NULL,
            shared_group       TEXT,
            icon_id            TEXT,
            enabled            INTEGER NOT NULL DEFAULT 1,
            is_builtin         INTEGER NOT NULL DEFAULT 0
        );

        -- Skill Sources
        CREATE TABLE IF NOT EXISTS skill_sources (
            name        TEXT PRIMARY KEY,
            source_type TEXT NOT NULL,
            management_mode TEXT NOT NULL DEFAULT 'referenced',
            url         TEXT NOT NULL,
            subpath     TEXT,
            repo_key    TEXT NOT NULL,
            last_synced TEXT,
            local_head  TEXT
        );

        -- Skill Manifest
        CREATE TABLE IF NOT EXISTS skill_manifest (
            repo_key      TEXT NOT NULL,
            repo_path     TEXT NOT NULL,
            name          TEXT NOT NULL,
            description   TEXT NOT NULL,
            source        TEXT NOT NULL,
            relative_path TEXT NOT NULL,
            license       TEXT,
            author        TEXT,
            PRIMARY KEY (repo_key, repo_path)
        );

        -- Skill Installed
        CREATE TABLE IF NOT EXISTS skill_installed (
            repo_key     TEXT NOT NULL,
            repo_path    TEXT NOT NULL,
            source_name  TEXT NOT NULL,
            skill_name   TEXT NOT NULL,
            installed_at TEXT NOT NULL,
            PRIMARY KEY (repo_key, repo_path)
        );

        CREATE TABLE IF NOT EXISTS skill_installed_agents (
            repo_key      TEXT NOT NULL,
            repo_path     TEXT NOT NULL,
            agent_id      TEXT NOT NULL,
            symlink_path  TEXT,
            PRIMARY KEY (repo_key, repo_path, agent_id),
            FOREIGN KEY (repo_key, repo_path) REFERENCES skill_installed(repo_key, repo_path) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS skill_installed_projects (
            repo_key     TEXT NOT NULL,
            repo_path    TEXT NOT NULL,
            project_path TEXT NOT NULL,
            agent_id     TEXT NOT NULL,
            symlink_path TEXT,
            PRIMARY KEY (repo_key, repo_path, project_path, agent_id),
            FOREIGN KEY (repo_key, repo_path) REFERENCES skill_installed(repo_key, repo_path) ON DELETE CASCADE
        );

        -- Agent Graph: Session (corresponds to ChatSession struct)
        CREATE TABLE IF NOT EXISTS session (
            session_id     TEXT PRIMARY KEY,
            project        TEXT NOT NULL,
            task_id        TEXT NOT NULL,
            title          TEXT NOT NULL,
            agent          TEXT NOT NULL,
            acp_session_id TEXT,
            duty           TEXT,
            created_at     TEXT NOT NULL,
            updated_at     TEXT,
            launch_mode    TEXT NOT NULL DEFAULT 'acp',
            archived_at    TEXT,
            -- pinned to the top of its task's session list; NULL when not pinned
            pinned_at      TEXT,
            -- why the Agent can no longer be reached ('imported' | 'agent_expired');
            -- NULL for an ordinary Session. Terminal: history stays viewable.
            readonly_reason TEXT,
            readonly_meta   TEXT,
            -- who set the title (TitleSource); a title is only replaced by an
            -- equal or higher source
            title_source    INTEGER NOT NULL DEFAULT 0,
            -- config values chosen before the session existed (New page),
            -- JSON object keyed by config option id; sent with session/new
            initial_config  TEXT,
            -- the Session whose Agent spawned this one (grove_agent_spawn);
            -- NULL for a Session the user started
            parent_session_id TEXT,
            -- how the last turn ended, for the agent graph ('done' | 'error',
            -- '' for neither); NULL when no turn ran since this was recorded
            last_outcome TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_session_task ON session(project, task_id);

        -- Agent Graph: Edge (dependency between sessions)
        -- H6: FK to session(session_id) ON DELETE CASCADE — referential
        -- integrity at the DB layer; cascade_delete_for_session 仍保留作为
        -- 跨表 broadcast 的统一入口，但 DB 层会兜底所有遗漏路径。
        CREATE TABLE IF NOT EXISTS agent_edge (
            edge_id      INTEGER PRIMARY KEY AUTOINCREMENT,
            project      TEXT NOT NULL DEFAULT '',
            task_id      TEXT NOT NULL,
            from_session TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
            to_session   TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
            purpose      TEXT,
            created_at   TEXT NOT NULL,
            UNIQUE (from_session, to_session)
        );
        CREATE INDEX IF NOT EXISTS idx_edge_from ON agent_edge(from_session);
        CREATE INDEX IF NOT EXISTS idx_edge_to ON agent_edge(to_session);

        -- Agent Graph: Pending messages between sessions
        CREATE TABLE IF NOT EXISTS agent_pending_message (
            msg_id       TEXT PRIMARY KEY,
            project      TEXT NOT NULL DEFAULT '',
            task_id      TEXT NOT NULL,
            from_session TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
            to_session   TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
            body         TEXT NOT NULL,
            created_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pending_to ON agent_pending_message(to_session);
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_pair ON agent_pending_message(from_session, to_session);

        -- Custom Agent (persona): 用户基于已有 ACP base agent 定制的身份配置
        CREATE TABLE IF NOT EXISTS custom_agent (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            base_agent    TEXT NOT NULL,
            agent_config_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}',
            model         TEXT,
            mode          TEXT,
            effort        TEXT,
            duty          TEXT,
            system_prompt TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        );

        -- Persistent teammates, their immutable conversation segments and delegations.
        CREATE TABLE IF NOT EXISTS buddies (
            id TEXT PRIMARY KEY,
            project_hash TEXT NOT NULL UNIQUE,
            custom_agent_id TEXT NOT NULL,
            avatar TEXT,
            description TEXT NOT NULL DEFAULT '',
            active_session_id TEXT,
            sort_position INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            pinned_at TEXT
        );
        CREATE TABLE IF NOT EXISTS buddy_segments (
            session_id TEXT PRIMARY KEY REFERENCES session(session_id) ON DELETE CASCADE,
            buddy_id TEXT NOT NULL REFERENCES buddies(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            agent TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            UNIQUE (buddy_id, seq)
        );
        CREATE TABLE IF NOT EXISTS buddy_delegations (
            id TEXT PRIMARY KEY,
            buddy_id TEXT NOT NULL REFERENCES buddies(id) ON DELETE CASCADE,
            from_session TEXT NOT NULL,
            target_project TEXT NOT NULL,
            target_task TEXT NOT NULL,
            target_session TEXT NOT NULL,
            title TEXT NOT NULL,
            brief TEXT NOT NULL,
            status TEXT NOT NULL,
            last_result TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_buddy_delegations_buddy
            ON buddy_delegations(buddy_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS buddy_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sort_position INTEGER,
            pinned_at TEXT,
            archived_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS buddy_group_members (
            group_id TEXT NOT NULL REFERENCES buddy_groups(id) ON DELETE CASCADE,
            buddy_id TEXT NOT NULL REFERENCES buddies(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            agent TEXT NOT NULL,
            seen_seq INTEGER NOT NULL,
            pending_wake TEXT,
            left_at TEXT,
            PRIMARY KEY (group_id, buddy_id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_buddy_group_members_session
            ON buddy_group_members(session_id);
        CREATE TABLE IF NOT EXISTS buddy_group_messages (
            group_id TEXT NOT NULL REFERENCES buddy_groups(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            sender_kind TEXT NOT NULL,
            sender_id TEXT,
            text TEXT NOT NULL,
            mentions TEXT NOT NULL DEFAULT '[]',
            attachments TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            PRIMARY KEY (group_id, seq)
        );

        CREATE TRIGGER IF NOT EXISTS buddy_ended_session_update
        BEFORE UPDATE ON session
        WHEN EXISTS(SELECT 1 FROM buddy_segments WHERE session_id = OLD.session_id AND ended_at IS NOT NULL)
        BEGIN SELECT RAISE(ABORT, 'buddy_segment_read_only'); END;
        CREATE TRIGGER IF NOT EXISTS buddy_segment_session_delete
        BEFORE DELETE ON session
        WHEN EXISTS(SELECT 1 FROM buddy_segments WHERE session_id = OLD.session_id)
        BEGIN SELECT RAISE(ABORT, 'buddy_segment_read_only'); END;

        CREATE TRIGGER IF NOT EXISTS buddy_segment_session_archive
        BEFORE UPDATE OF archived_at ON session
        WHEN EXISTS(SELECT 1 FROM buddy_segments WHERE session_id = OLD.session_id) AND NEW.archived_at IS NOT OLD.archived_at
        BEGIN SELECT RAISE(ABORT, 'Use Buddy archive instead of archiving its Segment'); END;


        -- Plugins registry. One row per installed/registered plugin (a folder
        -- containing plugin.json). `source` decides where local_path points and
        -- whether delete removes files:
        --   'dev'   → local_path is the user's own folder (referenced, not
        --             copied; edits hot-reload; delete only drops the row).
        --   'local' → copied into ~/.grove/plugins/<id> (delete removes files).
        --   'git'   → cloned into ~/.grove/plugins/<id> from git_url[/subpath]
        --             (delete removes files).
        CREATE TABLE IF NOT EXISTS plugins (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            version       TEXT NOT NULL DEFAULT '0.0.0',
            source        TEXT NOT NULL,
            local_path    TEXT NOT NULL UNIQUE,
            git_url       TEXT,
            subpath       TEXT,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL,
            approved_digest TEXT
        );

        -- Unified extension catalog discovered from Skill sources. Skills keep
        -- their richer normalized manifest table; Plugin and MCP manifests are
        -- stored verbatim so their type-specific detail/install flows can
        -- evolve without flattening either format into a lowest-common-denominator.
        CREATE TABLE IF NOT EXISTS extension_artifacts (
            repo_key       TEXT NOT NULL,
            repo_path      TEXT NOT NULL,
            source_name    TEXT NOT NULL,
            kind           TEXT NOT NULL,
            name           TEXT NOT NULL,
            version        TEXT,
            description    TEXT NOT NULL DEFAULT '',
            relative_path  TEXT NOT NULL,
            manifest_json  TEXT NOT NULL,
            PRIMARY KEY (repo_key, repo_path, kind)
        );

        -- User-facing aliases survive catalog refreshes without changing the
        -- manifest name used as the Agent's MCP connection identity.
        CREATE TABLE IF NOT EXISTS mcp_display_names (
            repo_key       TEXT NOT NULL,
            repo_path      TEXT NOT NULL,
            display_name   TEXT NOT NULL,
            PRIMARY KEY (repo_key, repo_path)
        );

        -- A standalone MCP is installed for canonical ACP Agent ids. The
        -- server definition remains in server.json; this table stores only the
        -- user's runtime choice, scope, and supplied variable values.
        CREATE TABLE IF NOT EXISTS mcp_installations (
            repo_key        TEXT NOT NULL,
            repo_path       TEXT NOT NULL,
            source_name     TEXT NOT NULL,
            agent_id        TEXT NOT NULL,
            scope           TEXT NOT NULL,
            project_path    TEXT NOT NULL DEFAULT '',
            runtime_json    TEXT NOT NULL DEFAULT '{}',
            values_json     TEXT NOT NULL DEFAULT '{}',
            enabled         INTEGER NOT NULL DEFAULT 1,
            installed_at    TEXT NOT NULL,
            PRIMARY KEY (repo_key, repo_path, agent_id, scope, project_path)
        );

        -- The single source of truth for what agents grove can launch.
        -- One row per agent. Multiple install channels (npx + binary + …) live
        -- in the `installations` JSON column; `selected_install_method` picks
        -- which channel is active.
        -- See `src/storage/installed_agents.rs` for the canonical shape.
        CREATE TABLE IF NOT EXISTS installed_agents (
            id                        TEXT PRIMARY KEY,
            installations             TEXT NOT NULL,                       -- JSON array of {method, version, install_path?, status, ...}
            selected_install_method   TEXT NOT NULL,                       -- 'npx' | 'binary' | 'uvx' | 'external'
            args_override             TEXT NOT NULL DEFAULT '[]',          -- JSON array of strings
            env_override              TEXT NOT NULL DEFAULT '{}',          -- JSON map
            acp_protocol_version      INTEGER NOT NULL DEFAULT 1,
            auto_update               INTEGER NOT NULL DEFAULT 1,
            capability_snapshot_json  TEXT,
            capability_updated_at     TEXT,
            hidden                    INTEGER NOT NULL DEFAULT 0,
            created_at                TEXT NOT NULL,
            updated_at                TEXT NOT NULL
        );

        -- One-time default Agent initialization, independent of installed rows.
        -- Uninstalling every default Agent must never reset onboarding.
        CREATE TABLE IF NOT EXISTS agent_onboarding (
            id           INTEGER PRIMARY KEY CHECK (id = 1),
            completed_at TEXT NOT NULL
        );

        -- v2.6: One-time id remap audit. Rows that the 2.5→2.6 migration
        -- *touched* (rewrote installed_agents.id / session.agent / custom_agent.base_agent
        -- from a legacy id to its canonical successor) get a row here.
        -- Subsequent launches skip the work — the row is the proof the value
        -- was already remapped. We never delete rows; the table is append-only
        -- and the unique index on (table_name, source_id) keeps it bounded.
        CREATE TABLE IF NOT EXISTS installed_agents_id_remap (
            table_name     TEXT NOT NULL,
            source_id      TEXT NOT NULL,
            canonical_id   TEXT NOT NULL,
            migrated_at    TEXT NOT NULL,
            PRIMARY KEY (table_name, source_id)
        );

        -- Review Comments
        CREATE TABLE IF NOT EXISTS review_comments (
            id           INTEGER NOT NULL,
            project_key  TEXT NOT NULL,
            task_id      TEXT NOT NULL,
            comment_type TEXT NOT NULL DEFAULT 'inline',
            file_path    TEXT,
            side         TEXT,
            start_line   INTEGER,
            end_line     INTEGER,
            content      TEXT NOT NULL,
            agent        TEXT NOT NULL DEFAULT '',
            model_name   TEXT NOT NULL DEFAULT '',
            role         TEXT NOT NULL DEFAULT '',
            timestamp    TEXT NOT NULL,
            status       TEXT NOT NULL DEFAULT 'open',
            anchor_text  TEXT,
            PRIMARY KEY (project_key, task_id, id)
        );

        CREATE TABLE IF NOT EXISTS review_replies (
            id          INTEGER NOT NULL,
            comment_id  INTEGER NOT NULL,
            project_key TEXT NOT NULL,
            task_id     TEXT NOT NULL,
            content     TEXT NOT NULL,
            agent       TEXT NOT NULL DEFAULT '',
            model_name  TEXT NOT NULL DEFAULT '',
            role        TEXT NOT NULL DEFAULT '',
            timestamp   TEXT NOT NULL,
            PRIMARY KEY (project_key, task_id, comment_id, id),
            FOREIGN KEY (project_key, task_id, comment_id)
                REFERENCES review_comments(project_key, task_id, id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS ix_review_comments_status
            ON review_comments(project_key, task_id, status);

        -- Per-turn token usage (Layer A). One row per agent prompt response;
        -- written from acp::handle_session_notification when Complete is emitted.
        -- Per-turn delta values (not session totals) — confirmed empirically.
        CREATE TABLE IF NOT EXISTS chat_token_usage (
            id                 INTEGER PRIMARY KEY,
            project_key        TEXT    NOT NULL,
            task_id            TEXT,
            chat_id            TEXT,
            automation_run_id  TEXT,
            agent              TEXT    NOT NULL,
            model              TEXT,
            input_tokens       INTEGER NOT NULL,
            cached_read_tokens INTEGER,
            output_tokens      INTEGER NOT NULL,
            total_tokens       INTEGER NOT NULL,
            start_ts           INTEGER NOT NULL,
            end_ts             INTEGER NOT NULL,
            cost_amount        REAL,
            cost_currency      TEXT,
            CHECK(
                (automation_run_id IS NULL AND task_id IS NOT NULL AND chat_id IS NOT NULL)
                OR
                (automation_run_id IS NOT NULL AND task_id IS NULL AND chat_id IS NULL)
            )
        );

        -- Stats hot path: GROUP BY date(end_ts, 'unixepoch') WHERE project_key = ?
        CREATE INDEX IF NOT EXISTS ix_chat_token_usage_proj_end
            ON chat_token_usage(project_key, end_ts);
        CREATE INDEX IF NOT EXISTS ix_chat_token_usage_end
            ON chat_token_usage(end_ts);
        -- Append-only short-term memory emitted by agents while working in a
        -- task. Logs retain their origin but carry no long-term scope. There
        -- is no task FK so deleting a task cannot silently discard logs that
        -- have not been organized yet.
        CREATE TABLE IF NOT EXISTS memory_logs (
            id          TEXT PRIMARY KEY,
            project_id  TEXT NOT NULL,
            task_id     TEXT NOT NULL,
            chat_id     TEXT,
            agent       TEXT,
            title       TEXT NOT NULL,
            tags_json   TEXT NOT NULL,
            description TEXT NOT NULL,
            created_at  TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS ix_memory_logs_project_created
            ON memory_logs(project_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ix_memory_logs_task_created
            ON memory_logs(project_id, task_id, created_at DESC);

        -- Long-term Project Memory. Markdown is the source of truth for the
        -- document fields; these columns are the projection used by list,
        -- search and the UI. Runtime ranking state lives only in SQLite.
        CREATE TABLE IF NOT EXISTS memory_entities (
            project_id   TEXT NOT NULL,
            entity_id    TEXT NOT NULL,
            file_path    TEXT NOT NULL,
            title        TEXT NOT NULL,
            description  TEXT NOT NULL,
            tags_json    TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            base_score   INTEGER NOT NULL DEFAULT 0 CHECK(base_score BETWEEN 0 AND 80),
            access_count INTEGER NOT NULL DEFAULT 0 CHECK(access_count >= 0),
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            PRIMARY KEY (project_id, entity_id),
            UNIQUE (project_id, file_path)
        );
        CREATE INDEX IF NOT EXISTS ix_memory_entities_project_rank
            ON memory_entities(project_id, base_score DESC, access_count DESC, updated_at DESC);

        -- Directed relationships between long-term Memories. Relations have
        -- the same deliberately small ranking model as Entities.
        CREATE TABLE IF NOT EXISTS memory_relations (
            id               TEXT PRIMARY KEY,
            project_id       TEXT NOT NULL,
            source_entity_id TEXT NOT NULL,
            target_entity_id TEXT NOT NULL,
            relation_type    TEXT NOT NULL,
            description      TEXT NOT NULL DEFAULT '',
            base_score       INTEGER NOT NULL DEFAULT 0 CHECK(base_score BETWEEN 0 AND 80),
            access_count     INTEGER NOT NULL DEFAULT 0 CHECK(access_count >= 0),
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL,
            UNIQUE(project_id, source_entity_id, target_entity_id, relation_type),
            FOREIGN KEY(project_id, source_entity_id)
                REFERENCES memory_entities(project_id, entity_id) ON DELETE CASCADE,
            FOREIGN KEY(project_id, target_entity_id)
                REFERENCES memory_entities(project_id, entity_id) ON DELETE CASCADE,
            CHECK(source_entity_id <> target_entity_id)
        );
        CREATE INDEX IF NOT EXISTS ix_memory_relations_source_rank
            ON memory_relations(project_id, source_entity_id, base_score DESC, access_count DESC);
        CREATE INDEX IF NOT EXISTS ix_memory_relations_target_rank
            ON memory_relations(project_id, target_entity_id, base_score DESC, access_count DESC);

        -- Automations: scheduled prompts that fire into a (task, chat session)
        -- pair on a cron schedule. task_template / session_template are JSON
        -- payloads consumed only when task_mode / session_mode = 'new'.
        CREATE TABLE IF NOT EXISTS automations (
            id               TEXT PRIMARY KEY,
            project          TEXT NOT NULL,
            name             TEXT NOT NULL,
            enabled          INTEGER NOT NULL DEFAULT 1,
            handler_key      TEXT NOT NULL DEFAULT 'builtin.task_prompt',
            agent_config_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}',
            task_mode        TEXT NOT NULL,        -- 'new' | 'existing'
            task_id          TEXT,
            task_template    TEXT,                 -- JSON {name,target,notes}
            session_mode     TEXT NOT NULL,        -- 'new' | 'existing'
            chat_id          TEXT,
            session_template TEXT,                 -- JSON {agent,title,custom_agent_id}
            prompt           TEXT NOT NULL,
            schedule_cron    TEXT NOT NULL,
            event_triggers_json TEXT NOT NULL DEFAULT '[]',
            last_run_at      INTEGER,
            last_run_status  TEXT,
            last_run_error   TEXT,
            next_run_at      INTEGER,
            created_at       INTEGER NOT NULL,
            updated_at       INTEGER NOT NULL,
            run_once_at      INTEGER,              -- one-shot fire time; cron ignored
            starts_at        INTEGER,              -- recurring window start (inclusive)
            ends_at          INTEGER               -- recurring window end (inclusive)
        );
        CREATE INDEX IF NOT EXISTS ix_automations_project
            ON automations(project, updated_at DESC);
        CREATE INDEX IF NOT EXISTS ix_automations_next_run
            ON automations(enabled, next_run_at);

        -- IM Connect: adapter credentials plus a platform-neutral Grove target.
        CREATE TABLE IF NOT EXISTS connects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            platform TEXT NOT NULL,
            domain TEXT NOT NULL DEFAULT 'feishu',
            enabled INTEGER NOT NULL DEFAULT 1,
            adapter_config_json TEXT NOT NULL DEFAULT '{}',
            -- Legacy credential columns are retained for on-disk compatibility;
            -- adapter_config_json is the canonical representation.
            app_id TEXT NOT NULL,
            app_secret TEXT NOT NULL,
            project_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            buddy_id TEXT,
            bound_chat_id TEXT,
            bound_user_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ix_connects_enabled
            ON connects(enabled, updated_at DESC);
        -- One Memory-owned configuration row per Project. Execution settings
        -- remain on the linked Automation; Memory only owns its product
        -- switch, organization policy and the association.
        CREATE TABLE IF NOT EXISTS memory_project_configs (
            project_id                 TEXT PRIMARY KEY,
            enabled                    INTEGER NOT NULL DEFAULT 0,
            deep_organization          INTEGER NOT NULL DEFAULT 0,
            pending_log_threshold      INTEGER,
            organization_automation_id TEXT NOT NULL UNIQUE,
            last_input_through_at      TEXT,
            created_at                 TEXT NOT NULL,
            updated_at                 TEXT NOT NULL,
            FOREIGN KEY(organization_automation_id)
                REFERENCES automations(id) ON DELETE RESTRICT
        );

        -- Automation run history. One row per trigger. Three-stage timeline:
        --   triggered_at  cron tick or manual click
        --   queued_at     prompt successfully entered the ACP pending queue
        --   completed_at  agent reported Complete or the user cancelled
        -- Status state machine:
        --   queued/running → waiting ↔ running
        --                  → failed  ↔ running
        --                  → success | cancelled
        -- waiting and failed remain recoverable through TaskChat. Only success
        -- and cancelled are terminal.
        -- agent_response captures up to 16KB of the agent's last_assistant_text
        -- at Complete time — NULL when the agent only ran tools (no text), or
        -- when the run never completed.
        --
        -- Snapshots (prompt_snapshot, agent_snapshot) are frozen at trigger
        -- time so editing the automation later doesn't rewrite history.
        CREATE TABLE IF NOT EXISTS automation_runs (
            id                 TEXT PRIMARY KEY,
            automation_id      TEXT NOT NULL,
            trigger_kind       TEXT NOT NULL,           -- 'cron' | 'manual'
            trigger_payload_json TEXT,
            prompt_snapshot    TEXT NOT NULL,
            agent_snapshot     TEXT,
            agent_config_snapshot_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}',
            input_json         TEXT NOT NULL DEFAULT '{}',
            execution_scope    TEXT NOT NULL DEFAULT 'task_chat',
            resolved_task_id   TEXT,
            resolved_chat_id   TEXT,
            triggered_at       INTEGER NOT NULL,
            queued_at          INTEGER,
            started_at         INTEGER,
            completed_at       INTEGER,
            status             TEXT NOT NULL,           -- queued|running|waiting|failed|cancelling|success|cancelled
            phase              TEXT,                    -- resolve_task|resolve_session|spawn_acp|queue|agent_run
            error              TEXT,
            agent_response     TEXT,                    -- last_assistant_text, max 16KB
            result_json        TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_automation_runs_by_automation
            ON automation_runs(automation_id, triggered_at DESC);
        CREATE INDEX IF NOT EXISTS ix_automation_runs_queued
            ON automation_runs(status, triggered_at) WHERE status = 'queued';

        -- Task share links this machine hands out (see storage::shares).
        CREATE TABLE IF NOT EXISTS task_shares (
            token        TEXT PRIMARY KEY,
            project_key  TEXT NOT NULL,
            task_id      TEXT NOT NULL,
            can_comment  INTEGER NOT NULL DEFAULT 0,
            expires_at   TEXT,
            max_opens    INTEGER,
            opens        INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            revoked_at   TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_task_shares_task
            ON task_shares(project_key, task_id);

        -- People who opened a share link. The key is what they hold; only its
        -- hash is kept. The name is theirs to choose.
        CREATE TABLE IF NOT EXISTS share_visitors (
            id           TEXT PRIMARY KEY,
            token        TEXT NOT NULL,
            kind         TEXT NOT NULL,
            name         TEXT NOT NULL,
            device       TEXT NOT NULL DEFAULT '',
            client       TEXT NOT NULL DEFAULT '',
            key_hash     TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            last_open_at TEXT,
            removed_at   TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_share_visitors_token
            ON share_visitors(token);

        -- Shares other people's Groves handed to this one.
        CREATE TABLE IF NOT EXISTS received_shares (
            id           TEXT PRIMARY KEY,
            url          TEXT NOT NULL UNIQUE,
            base_url     TEXT NOT NULL,
            token        TEXT NOT NULL,
            visitor_id   TEXT NOT NULL,
            visitor_key  TEXT NOT NULL,
            title        TEXT NOT NULL DEFAULT '',
            owner        TEXT NOT NULL DEFAULT '',
            project      TEXT NOT NULL DEFAULT '',
            can_comment  INTEGER NOT NULL DEFAULT 0,
            added_at     TEXT NOT NULL,
            seen_at      TEXT
        );

        -- Apps the user's Agents built. Code and data live in ~/.grove/apps.
        CREATE TABLE IF NOT EXISTS apps (
            id            TEXT PRIMARY KEY,
            name          TEXT NOT NULL,
            description   TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL,
            created_by    TEXT NOT NULL,
            last_by       TEXT NOT NULL,
            last_project  TEXT,
            last_task     TEXT,
            source_digest TEXT
        );
        -- What an App uses that the user turned off, or on again: folders,
        -- hosts and scheduled functions.
        CREATE TABLE IF NOT EXISTS app_access (
            app_id     TEXT NOT NULL,
            kind       TEXT NOT NULL,
            name       TEXT NOT NULL,
            value      TEXT NOT NULL,
            allowed    INTEGER NOT NULL,
            decided_at TEXT NOT NULL,
            PRIMARY KEY (app_id, kind, name)
        );
        -- A group decision overrides the original per-kind defaults for new requests.
        CREATE TABLE IF NOT EXISTS app_access_groups (
            app_id     TEXT NOT NULL,
            kind       TEXT NOT NULL,
            automatic  INTEGER NOT NULL,
            PRIMARY KEY (app_id, kind)
        );
        -- When Grove last called each function an App has scheduled.
        CREATE TABLE IF NOT EXISTS app_schedules (
            app_id     TEXT NOT NULL,
            function   TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            error      TEXT,
            PRIMARY KEY (app_id, function)
        );
        -- The version of an App the user let other people use, for which roles.
        CREATE TABLE IF NOT EXISTS app_releases (
            app_id      TEXT PRIMARY KEY,
            digest      TEXT NOT NULL,
            roles       TEXT NOT NULL,
            hidden      TEXT NOT NULL DEFAULT '{}',
            shared      TEXT NOT NULL DEFAULT '[]',
            released_at TEXT NOT NULL
        );
        -- An Agent asking the user to release what an App is now.
        CREATE TABLE IF NOT EXISTS app_release_requests (
            app_id       TEXT PRIMARY KEY,
            note         TEXT NOT NULL DEFAULT '',
            chat         TEXT NOT NULL,
            project      TEXT,
            task         TEXT,
            requested_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_links (
            token      TEXT PRIMARY KEY,
            app_id     TEXT NOT NULL,
            role       TEXT NOT NULL,
            expires_at TEXT,
            max_people INTEGER,
            people     INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_app_links_app ON app_links(app_id);
        -- People who opened an App's link. Kept when they are removed: their
        -- rows in the App's data still name them.
        CREATE TABLE IF NOT EXISTS app_visitors (
            id           TEXT PRIMARY KEY,
            app_id       TEXT NOT NULL,
            token        TEXT NOT NULL,
            name         TEXT NOT NULL,
            role         TEXT NOT NULL,
            key_hash     TEXT NOT NULL,
            created_at   TEXT NOT NULL,
            last_seen_at TEXT,
            removed_at   TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_app_visitors_token ON app_visitors(token);
    ",
    )?;

    // Column migrations for existing databases
    add_column_if_missing(conn, "connects", "buddy_id", "TEXT")?;
    // The share visitor who wrote a comment through a share link.
    add_column_if_missing(conn, "review_comments", "share_visitor", "TEXT")?;
    add_column_if_missing(conn, "review_replies", "share_visitor", "TEXT")?;
    add_column_if_missing(conn, "task_shares", "scope", "TEXT")?;
    // The latest Buddy message a follow-up waits on; lets startup reconcile it.
    add_column_if_missing(conn, "buddy_delegations", "round_message_id", "TEXT")?;
    // The user's order of Projects; NULL until moved, and those come first (newest first).
    add_column_if_missing(conn, "projects", "sort_position", "INTEGER")?;
    // Folders and hosts the user lets people use; none for releases before it.
    add_column_if_missing(conn, "app_releases", "shared", "TEXT NOT NULL DEFAULT '[]'")?;
    // ALTER TABLE ADD COLUMN is not idempotent in SQLite, so we ignore errors
    let _ = conn.execute_batch(
        "ALTER TABLE projects ADD COLUMN project_type TEXT NOT NULL DEFAULT 'repo';",
    );
    let _ =
        conn.execute_batch("ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;");
    // chat_id is nullable: pre-migration rows have no chat context, and the
    // notification UI falls back to navigating to the task only when NULL.
    let _ = conn.execute_batch("ALTER TABLE hook_notifications ADD COLUMN chat_id TEXT;");
    if !had_inbox {
        conn.execute_batch(
            "INSERT OR IGNORE INTO inbox_notifications (project_key, task_id, chat_id, level, timestamp, message)
             SELECT project_key, task_id, COALESCE(chat_id, ''), level, timestamp, message FROM hook_notifications;",
        )?;
    }
    // Plugins installed before approval existed keep working: approve what
    // their manifests ask for today. Only runs when the column is new.
    if conn
        .execute_batch("ALTER TABLE plugins ADD COLUMN approved_digest TEXT;")
        .is_ok()
    {
        approve_existing_plugins(conn);
    }
    let _ = conn.execute_batch("ALTER TABLE chat_token_usage ADD COLUMN cost_amount REAL;");
    let _ = conn.execute_batch("ALTER TABLE chat_token_usage ADD COLUMN cost_currency TEXT;");
    let _ = conn.execute_batch("ALTER TABLE chat_token_usage ADD COLUMN automation_run_id TEXT;");
    let _ = conn.execute_batch("ALTER TABLE session ADD COLUMN archived_at TEXT;");
    let _ = conn.execute_batch("ALTER TABLE buddies ADD COLUMN pinned_at TEXT;");
    if conn
        .execute_batch("ALTER TABLE session ADD COLUMN updated_at TEXT;")
        .is_ok()
    {
        // Backfill legacy sessions once. NULL can later be an explicit ACP
        // metadata clear and must survive reconnects and process restarts.
        conn.execute_batch("UPDATE session SET updated_at = created_at WHERE updated_at IS NULL;")?;
    }
    if conn
        .execute_batch("ALTER TABLE tasks ADD COLUMN sort_position INTEGER;")
        .is_ok()
    {
        // Seed the manual order from the previous recency order so the
        // sidebar looks unchanged until the user drags something.
        conn.execute_batch(
            "UPDATE tasks SET sort_position = (
                 SELECT rn * 1000 FROM (
                     SELECT project AS p, id AS i,
                            ROW_NUMBER() OVER (PARTITION BY project ORDER BY updated_at DESC) AS rn
                     FROM tasks WHERE status = 'active'
                 ) WHERE p = tasks.project AND i = tasks.id
             )
             WHERE status = 'active';",
        )?;
    }
    add_column_if_missing(conn, "session", "pinned_at", "TEXT")?;
    add_column_if_missing(conn, "session", "readonly_reason", "TEXT")?;
    add_column_if_missing(conn, "session", "readonly_meta", "TEXT")?;
    add_column_if_missing(
        conn,
        "session",
        "title_source",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(conn, "session", "initial_config", "TEXT")?;
    add_column_if_missing(conn, "session", "parent_session_id", "TEXT")?;
    add_column_if_missing(conn, "session", "last_outcome", "TEXT")?;
    add_column_if_missing(
        conn,
        "connects",
        "adapter_config_json",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    // Migrate the original Feishu-only fields once. New code never reads them;
    // they remain only so older databases can be opened without a table rebuild.
    conn.execute(
        "UPDATE connects SET adapter_config_json=json_object('app_id', app_id, 'app_secret', app_secret) WHERE adapter_config_json='{}' AND (app_id <> '' OR app_secret <> '')",
        [],
    )?;
    // Connect delivery state is intentionally process-local. Remove the
    // short-lived durable inbox used by earlier development builds; only the
    // `connects` configuration table remains persistent.
    conn.execute_batch("DROP TABLE IF EXISTS connect_inbound_messages;")?;
    // Voice Control was removed; its settings table goes with it.
    conn.execute_batch("DROP TABLE IF EXISTS voice_control_config;")?;
    let usage_task_not_null = {
        let mut stmt = conn.prepare("PRAGMA table_info(chat_token_usage)")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(1)?, row.get::<_, i64>(3)?))
        })?;
        let mut found = false;
        for (name, not_null) in rows.flatten() {
            if name == "task_id" && not_null != 0 {
                found = true;
                break;
            }
        }
        found
    };
    if usage_task_not_null {
        conn.execute_batch(
            "BEGIN;
             ALTER TABLE chat_token_usage RENAME TO chat_token_usage__legacy;
             CREATE TABLE chat_token_usage (
                 id INTEGER PRIMARY KEY,
                 project_key TEXT NOT NULL,
                 task_id TEXT,
                 chat_id TEXT,
                 automation_run_id TEXT,
                 agent TEXT NOT NULL,
                 model TEXT,
                 input_tokens INTEGER NOT NULL,
                 cached_read_tokens INTEGER,
                 output_tokens INTEGER NOT NULL,
                 total_tokens INTEGER NOT NULL,
                 start_ts INTEGER NOT NULL,
                 end_ts INTEGER NOT NULL,
                 cost_amount REAL,
                 cost_currency TEXT,
                 CHECK(
                    (automation_run_id IS NULL AND task_id IS NOT NULL AND chat_id IS NOT NULL)
                    OR
                    (automation_run_id IS NOT NULL AND task_id IS NULL AND chat_id IS NULL)
                 )
             );
             INSERT INTO chat_token_usage (
                 id, project_key, task_id, chat_id, automation_run_id, agent, model,
                 input_tokens, cached_read_tokens, output_tokens, total_tokens,
                 start_ts, end_ts, cost_amount, cost_currency
             )
             SELECT id, project_key, task_id, chat_id, NULL, agent, model,
                    input_tokens, cached_read_tokens, output_tokens, total_tokens,
                    start_ts, end_ts, cost_amount, cost_currency
             FROM chat_token_usage__legacy;
             DROP TABLE chat_token_usage__legacy;
             CREATE INDEX ix_chat_token_usage_proj_end ON chat_token_usage(project_key, end_ts);
             CREATE INDEX ix_chat_token_usage_end ON chat_token_usage(end_ts);
             CREATE INDEX ix_chat_token_usage_automation_run
                 ON chat_token_usage(automation_run_id, end_ts)
                 WHERE automation_run_id IS NOT NULL;
             COMMIT;",
        )?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS ix_chat_token_usage_automation_run
         ON chat_token_usage(automation_run_id, end_ts)
         WHERE automation_run_id IS NOT NULL;",
    )?;
    let _ = conn
        .execute_batch("ALTER TABLE installed_agents ADD COLUMN capability_snapshot_json TEXT;");
    let _ =
        conn.execute_batch("ALTER TABLE installed_agents ADD COLUMN capability_updated_at TEXT;");
    let _ = conn.execute_batch(
        "ALTER TABLE installed_agents ADD COLUMN acp_protocol_version INTEGER NOT NULL DEFAULT 1;",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE installed_agents ADD COLUMN auto_update INTEGER NOT NULL DEFAULT 1;",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE skill_sources ADD COLUMN management_mode TEXT NOT NULL DEFAULT 'referenced';",
    );
    let _ = conn
        .execute_batch("ALTER TABLE share_visitors ADD COLUMN client TEXT NOT NULL DEFAULT '';");
    let _ = conn.execute_batch(
        "ALTER TABLE automations ADD COLUMN handler_key TEXT NOT NULL DEFAULT 'builtin.task_prompt';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE automations ADD COLUMN agent_config_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE automations ADD COLUMN event_triggers_json TEXT NOT NULL DEFAULT '[]';",
    );
    for column in ["run_once_at", "starts_at", "ends_at"] {
        let _ = conn.execute_batch(&format!(
            "ALTER TABLE automations ADD COLUMN {column} INTEGER;"
        ));
    }
    let _ = conn.execute_batch(
        "ALTER TABLE custom_agent ADD COLUMN agent_config_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}';",
    );
    let _ = conn
        .execute_batch("ALTER TABLE custom_agent ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;");
    let _ = conn.execute_batch(
        "ALTER TABLE custom_agent ADD COLUMN args_override_json TEXT NOT NULL DEFAULT '[]';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE custom_agent ADD COLUMN env_override_json TEXT NOT NULL DEFAULT '{}';",
    );
    let _ = conn.execute_batch("ALTER TABLE custom_agent ADD COLUMN acp_protocol_version INTEGER;");
    migrate_automation_agent_config(conn)?;
    if let Err(error) = merge_traex_into_trae(conn) {
        eprintln!("[migrate] merging TraeX into Trae failed: {error}");
    }
    let _ = conn.execute_batch("ALTER TABLE automation_runs ADD COLUMN trigger_payload_json TEXT;");
    let _ = conn.execute_batch(
        "ALTER TABLE automation_runs ADD COLUMN agent_config_snapshot_json TEXT NOT NULL DEFAULT '{\"source\":\"default\"}';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE automation_runs ADD COLUMN input_json TEXT NOT NULL DEFAULT '{}';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE automation_runs ADD COLUMN execution_scope TEXT NOT NULL DEFAULT 'task_chat';",
    );
    let _ = conn.execute_batch("ALTER TABLE automation_runs ADD COLUMN started_at INTEGER;");
    let _ = conn.execute_batch("ALTER TABLE automation_runs ADD COLUMN result_json TEXT;");
    let _ = conn.execute_batch(
        "ALTER TABLE memory_project_configs ADD COLUMN organization_automation_id TEXT;",
    );
    let _ = conn
        .execute_batch("ALTER TABLE memory_project_configs ADD COLUMN last_input_through_at TEXT;");
    let _ = conn.execute_batch(
        "ALTER TABLE memory_project_configs ADD COLUMN pending_log_threshold INTEGER;",
    );
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_memory_project_configs_automation
         ON memory_project_configs(organization_automation_id)
         WHERE organization_automation_id IS NOT NULL;",
    )?;
    // Streaming transcription mode + OS-wide global voice mode (added later).
    let _ = conn.execute_batch(
        "ALTER TABLE audio_config ADD COLUMN transcribe_mode TEXT NOT NULL DEFAULT 'batch';",
    );
    let _ = conn.execute_batch(
        "ALTER TABLE audio_config ADD COLUMN global_mode_enabled INTEGER NOT NULL DEFAULT 0;",
    );
    // PTT hold-to-talk activation delay (ms). Default matches the new
    // frontend default (500ms); existing rows fall back to the prior
    // 300ms behavior? No — we keep 500ms, which is what freshly-installed
    // users get. The default function in storage::ai ensures newly-created
    // AudioSettingsGlobal rows also use 500ms.
    let _ = conn.execute_batch(
        "ALTER TABLE audio_config ADD COLUMN ptt_activation_delay_ms INTEGER NOT NULL DEFAULT 500;",
    );
    let _ =
        conn.execute_batch("ALTER TABLE agent_edge ADD COLUMN project TEXT NOT NULL DEFAULT '';");
    let _ = conn.execute_batch(
        "ALTER TABLE agent_pending_message ADD COLUMN project TEXT NOT NULL DEFAULT '';",
    );
    conn.execute_batch(
        "UPDATE agent_edge
         SET project = COALESCE((SELECT s.project FROM session s WHERE s.session_id = agent_edge.from_session), project)
         WHERE project = '';
         UPDATE agent_pending_message
         SET project = COALESCE((SELECT e.project FROM agent_edge e
                                 WHERE e.from_session = agent_pending_message.from_session
                                   AND e.to_session = agent_pending_message.to_session), project)
         WHERE project = '';
         CREATE INDEX IF NOT EXISTS idx_edge_task ON agent_edge(project, task_id);
         CREATE INDEX IF NOT EXISTS idx_pending_task ON agent_pending_message(project, task_id);",
    )?;

    // H6: 旧库的 agent_edge / agent_pending_message 缺 FK；SQLite 不支持
    // ALTER TABLE 加 FK，所以做一次表重建。仅在 sqlite_master 中检测到这些
    // 表无 REFERENCES 时执行；用 sql 字段的 LIKE 判定，不依赖 PRAGMA。
    let needs_fk_migrate: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type='table' AND name IN ('agent_edge','agent_pending_message')
               AND sql NOT LIKE '%REFERENCES session%'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if needs_fk_migrate {
        // M-N4: 迁移会丢弃引用了不存在 session 的孤儿行 — 提前算一下要被丢的数量，
        // 让 ops 在升级日志里能看到。后续 gc_orphans 也会兜底。
        let orphan_edges: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_edge
                 WHERE from_session NOT IN (SELECT session_id FROM session)
                    OR to_session   NOT IN (SELECT session_id FROM session)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        let orphan_pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_pending_message
                 WHERE from_session NOT IN (SELECT session_id FROM session)
                    OR to_session   NOT IN (SELECT session_id FROM session)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if orphan_edges > 0 || orphan_pending > 0 {
            eprintln!(
                "[fk_migrate] dropping {} orphan edges and {} orphan pending messages \
                 (referenced sessions no longer exist)",
                orphan_edges, orphan_pending
            );
        }
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE agent_edge__new (
                 edge_id      INTEGER PRIMARY KEY AUTOINCREMENT,
                 project      TEXT NOT NULL DEFAULT '',
                 task_id      TEXT NOT NULL,
                 from_session TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
                 to_session   TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
                 purpose      TEXT,
                 created_at   TEXT NOT NULL,
                 UNIQUE (from_session, to_session)
             );
             INSERT INTO agent_edge__new
                 SELECT edge_id, project, task_id, from_session, to_session, purpose, created_at
                 FROM agent_edge
                 WHERE from_session IN (SELECT session_id FROM session)
                   AND to_session   IN (SELECT session_id FROM session);
             DROP TABLE agent_edge;
             ALTER TABLE agent_edge__new RENAME TO agent_edge;
             CREATE INDEX IF NOT EXISTS idx_edge_from ON agent_edge(from_session);
             CREATE INDEX IF NOT EXISTS idx_edge_to   ON agent_edge(to_session);
             CREATE INDEX IF NOT EXISTS idx_edge_task ON agent_edge(project, task_id);

             CREATE TABLE agent_pending_message__new (
                 msg_id       TEXT PRIMARY KEY,
                 project      TEXT NOT NULL DEFAULT '',
                 task_id      TEXT NOT NULL,
                 from_session TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
                 to_session   TEXT NOT NULL REFERENCES session(session_id) ON DELETE CASCADE,
                 body         TEXT NOT NULL,
                 created_at   TEXT NOT NULL
             );
             INSERT INTO agent_pending_message__new
                 SELECT msg_id, project, task_id, from_session, to_session, body, created_at
                 FROM agent_pending_message
                 WHERE from_session IN (SELECT session_id FROM session)
                   AND to_session   IN (SELECT session_id FROM session);
             DROP TABLE agent_pending_message;
             ALTER TABLE agent_pending_message__new RENAME TO agent_pending_message;
             CREATE INDEX IF NOT EXISTS idx_pending_to   ON agent_pending_message(to_session);
             CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_pair ON agent_pending_message(from_session, to_session);
             CREATE INDEX IF NOT EXISTS idx_pending_task ON agent_pending_message(project, task_id);
             COMMIT;",
        )?;
    }

    // keymap_overrides gained a composite PK (command_id, key) for multi-binding
    // support. Still in development, so there is NO data migration: if the legacy
    // single-column-PK table is present, just drop it and recreate it empty with
    // the composite key (user keymap customisations are disposable in dev). The
    // old shape is detected by its `command_id  TEXT PRIMARY KEY` declaration;
    // idempotent — the rebuilt table no longer matches the LIKE.
    let keymap_is_legacy: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type='table' AND name='keymap_overrides'
               AND sql LIKE '%command_id  TEXT PRIMARY KEY%'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if keymap_is_legacy {
        conn.execute_batch(
            "DROP TABLE keymap_overrides;
             CREATE TABLE keymap_overrides (
                 command_id  TEXT NOT NULL,
                 key         TEXT NOT NULL,
                 when_ctx    TEXT NOT NULL DEFAULT '',
                 scope       TEXT NOT NULL DEFAULT '',
                 PRIMARY KEY (command_id, key)
             );",
        )?;
    }

    // Add code-stat columns onto already-migrated v2.4 task tables (the v2.4
    // migration shipped without them). Idempotent — second call sees the
    // column already there and no-ops via the duplicate-column check below.
    add_column_if_missing(
        conn,
        "tasks",
        "code_additions",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        conn,
        "tasks",
        "code_deletions",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(conn, "tasks", "files_changed", "INTEGER NOT NULL DEFAULT 0")?;
    add_column_if_missing(conn, "auth_devices", "browser_id", "TEXT")?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS auth_device_browser ON auth_devices(scope, browser_id);",
    )?;

    // Legacy chat launch mode ("acp" / "terminal"). Terminal launch mode is
    // gone and nothing reads this column any more; it stays so older Grove
    // versions sharing this database keep working.
    add_column_if_missing(
        conn,
        "session",
        "launch_mode",
        "TEXT NOT NULL DEFAULT 'acp'",
    )?;

    add_turn_cost_column(conn)?;

    Ok(())
}

/// `chat_token_usage.cost_amount` is the agent's cumulative session cost when
/// the turn ended (ACP `usage_update.cost` is a session total), so adding it
/// up over turns counts every earlier turn again. `turn_cost` is the turn's
/// own cost. Rows from before the column existed are backfilled once: each
/// is its cumulative value minus the previous reported one of the same chat
/// and agent, or the whole value where the total dropped (a new agent
/// session). Statistics read `turn_cost` only.
fn add_turn_cost_column(conn: &Connection) -> Result<()> {
    let exists = |conn: &Connection| {
        conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('chat_token_usage') WHERE name = 'turn_cost'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
            > 0
    };
    if exists(conn) {
        return Ok(());
    }
    // The column and its backfill land together. Two Grove processes starting
    // at once both get here: the write lock is taken up front and the check
    // repeated, so the second sees the first one's work. Any error drops the
    // transaction, which rolls it back instead of leaving it open.
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    if exists(&tx) {
        return Ok(());
    }
    match tx.execute_batch("ALTER TABLE chat_token_usage ADD COLUMN turn_cost REAL;") {
        Ok(()) => {}
        Err(rusqlite::Error::SqliteFailure(_, Some(msg)))
            if msg.to_lowercase().contains("duplicate column") =>
        {
            return Ok(());
        }
        Err(error) => return Err(error.into()),
    }
    tx.execute_batch(
        "WITH ordered AS (
             SELECT id,
                    cost_amount AS cur,
                    LAG(cost_amount) OVER (
                        PARTITION BY COALESCE(chat_id, automation_run_id), agent
                        ORDER BY end_ts, id
                    ) AS prev
             FROM chat_token_usage
             WHERE cost_amount IS NOT NULL
         )
         UPDATE chat_token_usage
         SET turn_cost = CASE
             WHEN ordered.prev IS NULL OR ordered.cur < ordered.prev THEN ordered.cur
             ELSE ordered.cur - ordered.prev
         END
         FROM ordered
         WHERE ordered.id = chat_token_usage.id;",
    )?;
    tx.commit()?;
    Ok(())
}

/// Backfill the generic Agent selection from the legacy new-session template.
/// Existing explicit Config Options/Modes selections are never overwritten.
fn migrate_automation_agent_config(conn: &Connection) -> Result<()> {
    let rows = {
        let mut stmt = conn.prepare(
            "SELECT id, session_template, agent_config_json
             FROM automations WHERE handler_key = 'builtin.task_prompt'",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    for (id, template, config) in rows {
        let Some(agent_id) = template
            .as_deref()
            .and_then(|value| serde_json::from_str::<serde_json::Value>(value).ok())
            .and_then(|value| {
                value
                    .get("agent")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
            })
        else {
            continue;
        };
        let mut config = serde_json::from_str::<serde_json::Value>(&config)
            .unwrap_or_else(|_| serde_json::json!({ "source": "default" }));
        let Some(object) = config.as_object_mut() else {
            continue;
        };
        if object.get("source").and_then(serde_json::Value::as_str) != Some("default")
            || object.get("agent_id").is_some()
        {
            continue;
        }
        object.insert(
            "agent_id".to_string(),
            serde_json::json!(super::installed_agents::canonicalize_agent_id(&agent_id)),
        );
        conn.execute(
            "UPDATE automations SET agent_config_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&config)?, id],
        )?;
    }
    Ok(())
}

/// TraeX was an agent of its own (`traex`); it is now the same agent as Trae
/// (`traecli`), which runs either CLI. Move every stored `traex` id onto
/// `traecli`, so chats, Custom Agents, Buddies, Automations and Stats carry
/// on under the one agent. Where both had an install record, Trae's is kept
/// (External channels are rediscovered from PATH anyway), taking over the
/// settings the user gave TraeX's that Trae's leaves at the default. Runs at every open;
/// once nothing says `traex` it changes nothing.
fn merge_traex_into_trae(conn: &Connection) -> Result<()> {
    const OLD: &str = "traex";
    const NEW: &str = super::installed_agents::TRAE_ID;
    let tx = conn.unchecked_transaction()?;
    // Before TraeX's record goes, carry over what the user set on it that
    // Trae's record leaves at the default: its extra args and env, and an
    // auto-update turned off. The one agent stays hidden only if both were.
    tx.execute(
        "UPDATE installed_agents SET
             args_override = CASE
                 WHEN TRIM(installed_agents.args_override) IN ('', '[]') THEN x.args_override
                 ELSE installed_agents.args_override END,
             env_override = CASE
                 WHEN TRIM(installed_agents.env_override) IN ('', '{}') THEN x.env_override
                 ELSE installed_agents.env_override END,
             auto_update = MIN(installed_agents.auto_update, x.auto_update),
             hidden = MIN(installed_agents.hidden, x.hidden)
         FROM (SELECT args_override, env_override, auto_update, hidden
               FROM installed_agents WHERE id = ?1) AS x
         WHERE installed_agents.id = ?2",
        params![OLD, NEW],
    )?;
    tx.execute(
        "DELETE FROM installed_agents WHERE id = ?1
           AND EXISTS (SELECT 1 FROM installed_agents WHERE id = ?2)",
        params![OLD, NEW],
    )?;
    tx.execute(
        "UPDATE installed_agents SET id = ?2 WHERE id = ?1",
        params![OLD, NEW],
    )?;
    for (table, column) in [
        ("session", "agent"),
        ("custom_agent", "base_agent"),
        ("buddy_segments", "agent"),
        ("buddy_group_members", "agent"),
        ("chat_token_usage", "agent"),
        ("memory_logs", "agent"),
    ] {
        tx.execute(
            &format!("UPDATE {table} SET {column} = ?2 WHERE {column} = ?1"),
            params![OLD, NEW],
        )?;
    }
    for (table, column, path) in [
        ("automations", "agent_config_json", "$.agent_id"),
        ("automations", "session_template", "$.agent"),
        ("custom_agent", "agent_config_json", "$.agent_id"),
    ] {
        tx.execute(
            &format!(
                "UPDATE {table} SET {column} = json_set({column}, '{path}', ?2)
                 WHERE json_valid({column}) AND json_extract({column}, '{path}') = ?1"
            ),
            params![OLD, NEW],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// `ALTER TABLE ... ADD COLUMN` swallowing the "duplicate column name" error
/// SQLite returns when the column already exists. Lets us evolve a previously
/// installed schema without managing a per-column migration version.
/// Approve every registered plugin for what its manifest asks today. Used once,
/// when plugin approval is introduced, so existing installs keep working.
fn approve_existing_plugins(conn: &Connection) {
    let rows: Vec<(String, String)> = match conn.prepare("SELECT id, local_path FROM plugins") {
        Ok(mut stmt) => stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|rows| rows.filter_map(|r| r.ok()).collect())
            .unwrap_or_default(),
        Err(_) => return,
    };
    for (id, local_path) in rows {
        if let Some(digest) = crate::plugins::approval::security_digest(&local_path) {
            let _ = conn.execute(
                "UPDATE plugins SET approved_digest = ?1 WHERE id = ?2",
                rusqlite::params![digest, id],
            );
        }
    }
}

fn add_column_if_missing(conn: &Connection, table: &str, column: &str, decl: &str) -> Result<()> {
    let sql = format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, decl);
    match conn.execute(&sql, []) {
        Ok(_) => Ok(()),
        Err(rusqlite::Error::SqliteFailure(_, Some(msg)))
            if msg.to_lowercase().contains("duplicate column") =>
        {
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}

// ============================================================================
// File → SQLite migration (v1.x → v2.0)
// ============================================================================

/// Migrate all legacy files into SQLite. Each module is its own transaction.
/// Original files are left untouched — use `grove migrate --prune` to remove them.
///
/// Note: some migration functions use the storage API (e.g. `ai::save_audio_global`)
/// which internally calls `connection()`. To avoid deadlock, we acquire and release
/// the connection separately for each module.
pub fn migrate_from_files() {
    // These use conn directly (manual SQL inserts)
    {
        let conn = connection();
        migrate_projects(&conn);
    }
    {
        let conn = connection();
        migrate_taskgroups(&conn);
    }
    {
        let conn = connection();
        migrate_providers(&conn);
    }
    // These use the storage API which calls connection() internally
    migrate_audio_global();
    migrate_audio_projects();
    migrate_skills_all();

    let _ = super::taskgroups::ensure_system_groups();
}

pub fn run_agent_graph_startup_maintenance() {
    {
        let conn = connection();
        if let Err(e) = super::migrate_chats::migrate_chats_toml_to_sqlite(&conn) {
            eprintln!("[warning] chats.toml migration failed: {}", e);
        }
    }

    {
        let conn = connection();
        match super::agent_graph::gc_orphans(&conn) {
            Ok(stats)
                if stats.sessions_deleted > 0
                    || stats.edges_deleted > 0
                    || stats.pending_messages_deleted > 0 =>
            {
                eprintln!(
                    "[warning] agent graph GC removed {} session(s), {} edge(s), {} pending message(s)",
                    stats.sessions_deleted, stats.edges_deleted, stats.pending_messages_deleted
                );
            }
            Ok(_) => {}
            Err(e) => eprintln!("[warning] agent graph GC failed: {}", e),
        }
    }
}

fn migrate_projects(conn: &Connection) {
    let projects_dir = grove_dir().join("projects");
    if !projects_dir.exists() {
        return;
    }
    let entries = match std::fs::read_dir(&projects_dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    #[derive(serde::Deserialize)]
    struct P {
        name: String,
        path: String,
        #[serde(default)]
        added_at: Option<chrono::DateTime<chrono::Utc>>,
        #[serde(default = "super::database::default_true_for_migration")]
        is_git_repo: bool,
    }

    // Collect all projects first, then dedupe by path keeping newest added_at
    let mut all: Vec<(String, P)> = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let toml_path = dir.join("project.toml");
        if !toml_path.exists() {
            continue;
        }
        let hash = entry.file_name().to_string_lossy().to_string();

        let content = match std::fs::read_to_string(&toml_path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let p: P = match toml::from_str(&content) {
            Ok(v) => v,
            Err(_) => continue,
        };

        all.push((hash, p));
    }

    // Sort by added_at descending so newest comes first (None = oldest)
    let min_dt = chrono::DateTime::<chrono::Utc>::MIN_UTC;
    all.sort_by(|a, b| {
        let a_time = a.1.added_at.unwrap_or(min_dt);
        let b_time = b.1.added_at.unwrap_or(min_dt);
        b_time.cmp(&a_time)
    });

    // Dedupe by path: first occurrence (newest) wins
    let mut seen_paths = std::collections::HashSet::new();
    for (hash, p) in &all {
        if !seen_paths.insert(p.path.clone()) {
            continue; // duplicate path, skip older entry
        }
        let added_at = p.added_at.unwrap_or_else(chrono::Utc::now).to_rfc3339();
        let _ = conn.execute(
            "INSERT OR IGNORE INTO projects (hash, name, path, is_git_repo, added_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![hash, p.name, p.path, p.is_git_repo, added_at],
        );
    }
    eprintln!("  [migrate] projects → SQLite done");
}

fn migrate_taskgroups(conn: &Connection) {
    let path = grove_dir().join("taskgroups.toml");
    if !path.exists() {
        return;
    }

    #[derive(serde::Deserialize)]
    struct TGFile {
        #[serde(default)]
        groups: Vec<super::taskgroups::TaskGroup>,
    }

    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(_) => return,
    };
    let file: TGFile = match toml::from_str(&content) {
        Ok(v) => v,
        Err(_) => return,
    };

    let tx = match conn.unchecked_transaction() {
        Ok(tx) => tx,
        Err(e) => {
            eprintln!("  [migrate] failed to begin transaction: {}", e);
            return;
        }
    };
    for g in &file.groups {
        let _ = tx.execute(
            "INSERT OR IGNORE INTO task_groups (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![g.id, g.name, g.color, g.created_at.to_rfc3339()],
        );
        for s in &g.slots {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO task_group_slots (group_id, position, project_id, task_id, target_chat_id) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![g.id, s.position as i64, s.project_id, s.task_id, s.target_chat_id],
            );
        }
    }
    let _ = tx.commit();
    eprintln!("  [migrate] taskgroups → SQLite done");
}

fn migrate_providers(conn: &Connection) {
    let path = grove_dir().join("ai").join("providers.json");
    if !path.exists() {
        return;
    }

    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(_) => return,
    };
    let data: super::ai::ProvidersData = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(_) => return,
    };

    let tx = match conn.unchecked_transaction() {
        Ok(tx) => tx,
        Err(e) => {
            eprintln!("  [migrate] failed to begin transaction: {}", e);
            return;
        }
    };
    for p in &data.providers {
        let _ = tx.execute(
            "INSERT OR IGNORE INTO ai_providers (id, name, provider_type, base_url, api_key, model, status) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![p.id, p.name, p.provider_type, p.base_url, p.api_key, p.model, p.status],
        );
    }
    let _ = tx.commit();
    eprintln!("  [migrate] ai/providers → SQLite done");
}

fn migrate_audio_global() {
    let path = grove_dir().join("ai").join("audio.json");
    if !path.exists() {
        return;
    }

    // Skip if already migrated (audio_config row exists)
    let already: bool = connection()
        .query_row("SELECT COUNT(*) FROM audio_config WHERE id = 1", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap_or(0)
        > 0;
    if already {
        return;
    }

    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(_) => return,
    };
    let data: super::ai::AudioSettingsGlobal = match serde_json::from_str(&content) {
        Ok(v) => v,
        Err(_) => return,
    };

    let _ = super::ai::save_audio_global(&data);
    eprintln!("  [migrate] ai/audio (global) → SQLite done");
}

fn migrate_audio_projects() {
    let projects_dir = grove_dir().join("projects");
    if !projects_dir.exists() {
        return;
    }
    let entries = match std::fs::read_dir(&projects_dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let audio_path = dir.join("ai").join("audio.json");
        if !audio_path.exists() {
            continue;
        }

        let hash = entry.file_name().to_string_lossy().to_string();
        let content = match std::fs::read_to_string(&audio_path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let data: super::ai::AudioSettingsProject = match serde_json::from_str(&content) {
            Ok(v) => v,
            Err(_) => continue,
        };

        let _ = super::ai::save_audio_project(&hash, &data);
    }
    eprintln!("  [migrate] ai/audio (project) → SQLite done");
}

fn migrate_skills_all() {
    // Skip if already migrated — check skill_sources (always populated after a full migration)
    let already: bool = connection()
        .query_row("SELECT COUNT(*) FROM skill_sources", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap_or(0)
        > 0;
    if already {
        eprintln!("  [migrate] skills → already in SQLite, skipping");
        return;
    }

    let skills_dir = grove_dir().join("skills");

    let read_file = |filename: &str| -> Option<String> {
        let path = skills_dir.join(filename);
        if path.exists() {
            std::fs::read_to_string(&path).ok()
        } else {
            None
        }
    };

    // Agents (no repo_key involved)
    if let Some(content) = read_file("agents.toml") {
        if let Ok(data) = toml::from_str::<super::skills::AgentsFile>(&content) {
            let _ = super::skills::save_agents(&data);
        }
    }

    // Sources: build old_key → new_key mapping by recomputing FNV from url
    let mut key_remap: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    if let Some(content) = read_file("sources.toml") {
        if let Ok(mut data) = toml::from_str::<super::skills::SourcesFile>(&content) {
            for src in &mut data.sources {
                let new_key = super::skills::compute_repo_key(&src.url);
                if !src.repo_key.is_empty() && src.repo_key != new_key {
                    key_remap.insert(src.repo_key.clone(), new_key.clone());
                }
                src.repo_key = new_key;
            }
            let _ = super::skills::save_sources(&data);
        }
    }

    // Manifest: remap repo_key
    if let Some(content) = read_file("manifest.toml") {
        if let Ok(mut data) = toml::from_str::<super::skills::ManifestFile>(&content) {
            for entry in &mut data.skills {
                if let Some(new_key) = key_remap.get(&entry.repo_key) {
                    entry.repo_key = new_key.clone();
                }
            }
            let _ = super::skills::save_manifest(&data);
        }
    }

    // Installed: remap repo_key
    if let Some(content) = read_file("installed.toml") {
        if let Ok(mut data) = toml::from_str::<super::skills::InstalledFile>(&content) {
            for skill in &mut data.installed {
                if let Some(new_key) = key_remap.get(&skill.repo_key) {
                    skill.repo_key = new_key.clone();
                }
            }
            let _ = super::skills::save_installed(&data);
        }
    }

    if !key_remap.is_empty() {
        eprintln!(
            "  [migrate] skills: remapped {} repo_key(s) to stable FNV hash",
            key_remap.len()
        );
    }
    eprintln!("  [migrate] skills → SQLite done");
}

fn default_true_for_migration() -> bool {
    true
}

/// Migrate tasks from per-project tasks.toml + archived.toml to SQLite (v2.3 → v2.4).
///
/// Caller (`ensure_storage_version`) gates this on the storage version bump,
/// so it runs at most once per upgrade. Idempotency comes from per-row
/// `INSERT OR IGNORE` against the (project, id) primary key — we deliberately
/// do **not** stack a global "tasks table non-empty → bail" guard on top.
/// That guard was the original v2.4 design; it false-positived on contaminated
/// dev DBs (leftover `cargo test` rows) and let the version flip to 2.4
/// without real data, after which `gc_orphans` saw an "empty" tasks table and
/// wiped all chat sessions. Trust the row-level idempotency only.
pub fn migrate_tasks_toml_to_sqlite() {
    let projects_dir = grove_dir().join("projects");
    if !projects_dir.exists() {
        return;
    }
    let entries = match std::fs::read_dir(&projects_dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    let mut total_migrated: u32 = 0;

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let project_key = entry.file_name().to_string_lossy().to_string();

        for (filename, status_str) in &[("tasks.toml", "active"), ("archived.toml", "archived")] {
            let toml_path = dir.join(filename);
            if !toml_path.exists() {
                continue;
            }
            let content = match std::fs::read_to_string(&toml_path) {
                Ok(c) => c,
                Err(e) => {
                    eprintln!(
                        "  [migrate] tasks.toml read failed for {}/{}: {}",
                        project_key, filename, e
                    );
                    continue;
                }
            };
            let data: toml::Value = match toml::from_str(&content) {
                Ok(d) => d,
                Err(e) => {
                    eprintln!(
                        "  [migrate] tasks.toml parse failed for {}/{}: {}",
                        project_key, filename, e
                    );
                    continue;
                }
            };
            let tasks = match data.get("tasks").and_then(|t| t.as_array()) {
                Some(a) => a,
                None => continue,
            };

            let conn = connection();
            let tx = match conn.unchecked_transaction() {
                Ok(tx) => tx,
                Err(_) => continue,
            };

            for task in tasks {
                let id = match task.get("id").and_then(|v| v.as_str()) {
                    Some(s) => s,
                    None => continue,
                };
                let name = task.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let branch = task.get("branch").and_then(|v| v.as_str()).unwrap_or("");
                let target = task.get("target").and_then(|v| v.as_str()).unwrap_or("");
                let worktree_path = task
                    .get("worktree_path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let created_at = task
                    .get("created_at")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let updated_at = task
                    .get("updated_at")
                    .and_then(|v| v.as_str())
                    .unwrap_or(created_at);
                let multiplexer = task
                    .get("multiplexer")
                    .and_then(|v| v.as_str())
                    .unwrap_or("tmux");
                let session_name = task
                    .get("session_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let created_by = task
                    .get("created_by")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let archived_at = task.get("archived_at").and_then(|v| v.as_str());
                let is_local = task
                    .get("is_local")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                // Carry the archive-time diff snapshot across the migration.
                // Without these fields archived rows show 0/0/0 in the stats
                // page even when the old tasks.toml had real numbers.
                let code_additions = task
                    .get("code_additions")
                    .and_then(|v| v.as_integer())
                    .unwrap_or(0)
                    .max(0);
                let code_deletions = task
                    .get("code_deletions")
                    .and_then(|v| v.as_integer())
                    .unwrap_or(0)
                    .max(0);
                let files_changed = task
                    .get("files_changed")
                    .and_then(|v| v.as_integer())
                    .unwrap_or(0)
                    .max(0);

                if let Err(e) = tx.execute(
                    "INSERT OR IGNORE INTO tasks (project, id, name, branch, target, worktree_path, initial_commit, created_at, updated_at, status, multiplexer, session_name, created_by, archived_at, is_local, code_additions, code_deletions, files_changed)
                     VALUES (?1,?2,?3,?4,?5,?6,NULL,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                    params![
                        project_key,
                        id,
                        name,
                        branch,
                        target,
                        worktree_path,
                        created_at,
                        updated_at,
                        status_str,
                        multiplexer,
                        session_name,
                        created_by,
                        archived_at,
                        is_local as i64,
                        code_additions,
                        code_deletions,
                        files_changed,
                    ],
                ) {
                    eprintln!(
                        "  [migrate] tasks.toml insert failed for {}/{}: {}",
                        project_key, id, e
                    );
                }
            }

            if let Err(e) = tx.commit() {
                eprintln!(
                    "  [migrate] tasks.toml commit failed for {}/{}: {}",
                    project_key, filename, e
                );
            } else {
                total_migrated += tasks.len() as u32;
            }
        }
    }

    if total_migrated > 0 {
        eprintln!(
            "  [migrate] tasks.toml/archived.toml → SQLite done ({} tasks)",
            total_migrated
        );
    }
}

/// Remap legacy agent ids to their canonical successors (v2.5 → v2.6).
///
/// Three places store agent ids that historic ChatSession.agent /
/// config.acp.agent_command values may have used:
///
///   - `installed_agents.id`     — marketplace install records
///   - `session.agent`           — agent graph session row
///   - `custom_agent.base_agent` — persona's underlying base agent
///
/// Each id gets rewritten to its canonical successor, with a row in
/// `installed_agents_id_remap` to mark the work done. Rows already remapped
/// (canonical id present, no remap row needed) are skipped — the work is
/// idempotent. The remap table is append-only and self-cleans via
/// `clear_remap_audit` once a source id is fully resolved (currently a
/// no-op, kept for future cleanup if the table grows).
///
/// Why this is a one-shot SQL pass instead of runtime alias lookup:
/// keeping a 1:1 id space at rest means every downstream read (`resolve_agent`,
/// `installed_agents::get`, the marketplace `agent_id` URL param) just does a
/// direct row lookup. The cost is one migration per upgrade; the win is zero
/// indirection forever after.
///
/// Returns `(installed_touched, sessions_touched, base_agents_touched)` for
/// the boot log.
pub fn migrate_installed_agents_id_remap() -> (u32, u32, u32) {
    use std::collections::HashSet;

    // Single shared alias table — same function the runtime used to reach
    // for. After this migration runs once, every on-disk id is canonical;
    // production code reads installed_agents / session.agent / config
    // directly without any runtime alias resolution.
    fn canonical_for(id: &str) -> Option<String> {
        let canon = crate::storage::installed_agents::canonicalize_agent_id(id);
        if canon == id {
            None
        } else {
            Some(canon)
        }
    }

    /// Local copies of `installed_agents::parse_args` / `parse_env` —
    /// those fns are private. Returns empty defaults on parse failure
    /// (the rows were written by a prior grove version, so we trust
    /// the shape but defend against corruption).
    fn parse_args_json(s: Option<&str>) -> Vec<String> {
        s.and_then(|json| serde_json::from_str::<Vec<String>>(json).ok())
            .unwrap_or_default()
    }
    fn parse_env_json(s: Option<&str>) -> std::collections::HashMap<String, String> {
        s.and_then(|json| {
            serde_json::from_str::<std::collections::HashMap<String, String>>(json).ok()
        })
        .unwrap_or_default()
    }

    /// Distinct (source, target) pairs the caller should rewrite. Runs
    /// the given `select_sql` (a `SELECT DISTINCT <col> FROM <table>`
    /// statement), maps each value through `canonical_for`, and returns
    /// the unique (source, target) pairs that need rewriting.
    ///
    /// `table_label` is used only for log lines on SQL failure. We
    /// build a `HashSet<(String, String)>` so a value that maps to
    /// itself under `canonical_for` is skipped, and the same
    /// (source, target) pair from multiple rows is deduped.
    fn collect_remap_pairs(
        table_label: &str,
        select_sql: &str,
        conn: &rusqlite::Connection,
    ) -> HashSet<(String, String)> {
        let mut stmt = match conn.prepare(select_sql) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("  [migrate] {}: prepare failed: {}", table_label, e);
                return HashSet::new();
            }
        };
        let sources: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .ok()
            .map(|it| it.filter_map(|x| x.ok()).collect())
            .unwrap_or_default();
        drop(stmt);

        let mut out = HashSet::new();
        for s in sources {
            if let Some(t) = canonical_for(&s) {
                out.insert((s, t));
            }
        }
        out
    }

    let conn = connection();
    let now = Utc::now().to_rfc3339();

    // ── 1. installed_agents.id ──────────────────────────────────────────
    //
    // P1.4: collision path used to DELETE the legacy row outright —
    // that silently dropped the user's overrides (launch_mode,
    // args_override, env_override, hidden) if the canonical row was
    // all-default. New behavior: read both rows, merge (legacy prefs
    // win for prefs, canonical wins for install state), UPDATE the
    // canonical row, DELETE the legacy row.
    let mut installed_touched = 0u32;
    let mut stmt = match conn.prepare("SELECT id FROM installed_agents") {
        Ok(s) => s,
        Err(e) => {
            eprintln!("  [migrate] installed_agents.id: prepare failed: {}", e);
            return (0, 0, 0);
        }
    };
    let rows: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .ok()
        .map(|it| it.filter_map(|x| x.ok()).collect())
        .unwrap_or_default();
    drop(stmt);

    for source_id in rows {
        let Some(target) = canonical_for(&source_id) else {
            continue;
        };

        // Skip if we already wrote the remap row for this source. Means
        // a prior run partially completed.
        let already: bool = conn
            .query_row(
                "SELECT 1 FROM installed_agents_id_remap
                 WHERE table_name = 'installed_agents' AND source_id = ?1",
                params![&source_id],
                |_| Ok(true),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or(false);
        if already {
            continue;
        }

        // Collision check: does the canonical target already exist?
        let target_exists: bool = conn
            .query_row(
                "SELECT 1 FROM installed_agents WHERE id = ?1",
                params![&target],
                |_| Ok(true),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or(false);

        let tx = conn.unchecked_transaction().ok();
        let outcome: Result<()> = (|| {
            if target_exists {
                // Merge: read both, prefer legacy prefs over canonical
                // defaults, prefer canonical install state. We log
                // any non-default legacy fields we adopt so the user
                // can audit the merge via the boot log.
                let legacy = conn.query_row(
                    "SELECT version, install_method, install_path, status,
                            launch_mode, hidden, args_override, env_override
                     FROM installed_agents WHERE id = ?1",
                    params![&source_id],
                    |r| {
                        let method: String = r.get(1)?;
                        let status: String = r.get(3)?;
                        Ok((
                            r.get::<_, String>(0)?,         // version
                            method,                         // install_method
                            r.get::<_, Option<String>>(2)?, // install_path
                            status,                         // status
                            r.get::<_, String>(4)?,         // launch_mode
                            r.get::<_, i64>(5)?,            // hidden
                            r.get::<_, Option<String>>(6)?, // args_override
                            r.get::<_, Option<String>>(7)?, // env_override
                        ))
                    },
                )?;
                let legacy_args = parse_args_json(legacy.6.as_deref());
                let legacy_env = parse_env_json(legacy.7.as_deref());

                // Adopt legacy prefs IF they're non-default — i.e. the
                // user actually customized them. `launch_mode` default
                // is `"acp"` (see `InstalledAgent::launch_mode`); if
                // the legacy row has anything else, the user picked it.
                // `hidden` default is `0` (false).
                let legacy_launch_mode: &str = &legacy.4;
                let legacy_hidden: bool = legacy.5 != 0;
                let legacy_customized = !legacy_args.is_empty()
                    || !legacy_env.is_empty()
                    || legacy_launch_mode != "acp"
                    || legacy_hidden;

                if legacy_customized {
                    eprintln!(
                        "  [migrate] installed_agents.id: merging legacy {source} prefs \
                         (launch_mode={launch}, hidden={hidden}, args={nargs}, env={nenv}) into {target}",
                        source = source_id,
                        target = target,
                        launch = legacy_launch_mode,
                        hidden = legacy_hidden,
                        nargs = legacy_args.len(),
                        nenv = legacy_env.len(),
                    );
                    conn.execute(
                        "UPDATE installed_agents
                         SET launch_mode = ?1,
                             hidden      = ?2,
                             args_override = ?3,
                             env_override  = ?4,
                             updated_at  = ?5
                         WHERE id = ?6",
                        params![
                            legacy_launch_mode,
                            legacy.5,
                            serde_json::to_string(&legacy_args).unwrap_or_else(|_| "[]".into()),
                            serde_json::to_string(&legacy_env).unwrap_or_else(|_| "{}".into()),
                            &now,
                            &target,
                        ],
                    )?;
                }
                // Drop the legacy row; canonical row is now the
                // authoritative install record (with legacy prefs
                // merged in if non-default).
                conn.execute(
                    "DELETE FROM installed_agents WHERE id = ?1",
                    params![&source_id],
                )?;
            } else {
                // No collision — rename in place. The other columns stay
                // (version, install_method, install_path, args/env override,
                //  launch_mode, hidden) so the user's install state is
                //  preserved across the rename.
                conn.execute(
                    "UPDATE installed_agents SET id = ?1, updated_at = ?2 WHERE id = ?3",
                    params![&target, &now, &source_id],
                )?;
            }
            conn.execute(
                "INSERT OR REPLACE INTO installed_agents_id_remap
                    (table_name, source_id, canonical_id, migrated_at)
                 VALUES ('installed_agents', ?1, ?2, ?3)",
                params![&source_id, &target, &now],
            )?;
            Ok(())
        })();

        match (tx, outcome) {
            (Some(tx), Ok(())) => {
                let _ = tx.commit();
                installed_touched += 1;
            }
            (Some(tx), Err(e)) => {
                let _ = tx.rollback();
                eprintln!(
                    "  [migrate] installed_agents.id: {} → {} failed: {}",
                    source_id, target, e
                );
            }
            (None, Ok(())) => {
                installed_touched += 1;
            }
            (None, Err(e)) => {
                eprintln!(
                    "  [migrate] installed_agents.id: {} → {} failed (no tx): {}",
                    source_id, target, e
                );
            }
        }
    }

    // ── 2. session.agent (Agent Graph chat sessions) ────────────────────
    //
    // No collision possible — there's no UNIQUE/PRIMARY KEY on
    // session.agent, and multiple sessions can share the same agent
    // id. Strategy: scan once to find the distinct (source_id →
    // canonical) pairs, then for each pair run ONE bulk UPDATE
    // (`UPDATE session SET agent = canonical WHERE agent = source`).
    //
    // The remap table records one audit row per (table, source_id)
    // pair — not per session. P1.3 fixed the per-row skip bug the
    // old loop had (which left all but the first row unmigrated).
    let mut sessions_touched = 0u32;
    {
        // Distinct source→target pairs that need rewriting.
        let pairs =
            collect_remap_pairs("session.agent", "SELECT DISTINCT agent FROM session", &conn);
        for (source, target) in pairs {
            let n = conn
                .execute(
                    "UPDATE session SET agent = ?1 WHERE agent = ?2",
                    params![&target, &source],
                )
                .unwrap_or_else(|e| {
                    eprintln!(
                        "  [migrate] session.agent: bulk UPDATE {} → {} failed: {}",
                        source, target, e
                    );
                    0
                });
            if n > 0 {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO installed_agents_id_remap
                        (table_name, source_id, canonical_id, migrated_at)
                     VALUES ('session', ?1, ?2, ?3)",
                    params![&source, &target, &now],
                );
                sessions_touched += n as u32;
            }
        }
    }

    // ── 3. custom_agent.base_agent (persona underlying agent) ───────────
    let mut base_agents_touched = 0u32;
    {
        let pairs = collect_remap_pairs(
            "custom_agent.base_agent",
            "SELECT DISTINCT base_agent FROM custom_agent",
            &conn,
        );
        for (source, target) in pairs {
            let n = conn
                .execute(
                    "UPDATE custom_agent SET base_agent = ?1, updated_at = ?2
                     WHERE base_agent = ?3",
                    params![&target, &now, &source],
                )
                .unwrap_or_else(|e| {
                    eprintln!(
                        "  [migrate] custom_agent.base_agent: bulk UPDATE {} → {} failed: {}",
                        source, target, e
                    );
                    0
                });
            if n > 0 {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO installed_agents_id_remap
                        (table_name, source_id, canonical_id, migrated_at)
                     VALUES ('custom_agent', ?1, ?2, ?3)",
                    params![&source, &target, &now],
                );
                base_agents_touched += n as u32;
            }
        }
    }

    if installed_touched + sessions_touched + base_agents_touched > 0 {
        eprintln!(
            "  [migrate] agent id remap: installed_agents={} session.agent={} custom_agent.base_agent={}",
            installed_touched, sessions_touched, base_agents_touched
        );
    }

    (installed_touched, sessions_touched, base_agents_touched)
}

/// Migrate review comments from per-task `review.json` files to SQLite (v2.2 → v2.3).
/// Canonicalize `acp.agent_command` in `config.toml`. Runs alongside the
/// SQLite id remap so all on-disk references — table rows, JSON columns,
/// AND the TOML config — end up canonical. After this, no runtime code
/// needs an alias lookup.
///
/// Idempotent: rewriting an already-canonical id to itself is a no-op.
/// Columns across the schema that hold a project key.
const PROJECT_KEY_COLUMNS: [&str; 5] = [
    "project",
    "project_id",
    "project_hash",
    "project_key",
    "linked_project_id",
];

/// Move projects whose stored path is not in its normalized spelling onto the
/// key that spelling hashes to. Returns the `(old, new)` keys that moved.
///
/// Rows whose key is not the hash of their path are left alone, as are rows
/// whose new key already belongs to another project: merging two projects'
/// data is not a decision a migration can make.
fn rekey_projects(
    conn: &Connection,
    normalize: impl Fn(&str) -> String,
) -> Result<Vec<(String, String)>> {
    use crate::storage::workspace::project_hash;

    let projects = conn
        .prepare("SELECT hash, path FROM projects")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let tables = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut key_columns = Vec::new();
    for table in tables {
        let columns = conn
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for column in columns {
            if PROJECT_KEY_COLUMNS.contains(&column.as_str()) {
                key_columns.push((table.clone(), column));
            }
        }
    }

    let mut moved = Vec::new();
    for (old_key, old_path) in projects {
        let new_path = normalize(&old_path);
        if new_path == old_path || project_hash(&old_path) != old_key {
            continue;
        }
        let new_key = project_hash(&new_path);
        let taken: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE hash = ?1)",
            [&new_key],
            |row| row.get(0),
        )?;
        if taken {
            continue;
        }
        let tx = conn.unchecked_transaction()?;
        // References are rewritten table by table; they only agree at commit.
        tx.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        for (table, column) in &key_columns {
            tx.execute(
                &format!("UPDATE \"{table}\" SET \"{column}\" = ?1 WHERE \"{column}\" = ?2"),
                [&new_key, &old_key],
            )?;
        }
        tx.execute(
            "UPDATE tasks SET worktree_path = ?1 WHERE worktree_path = ?2",
            [&new_path, &old_path],
        )?;
        tx.execute(
            "UPDATE projects SET hash = ?1, path = ?2 WHERE hash = ?3",
            [&new_key, &new_path, &old_key],
        )?;
        tx.commit()?;
        moved.push((old_key, new_key));
    }
    Ok(moved)
}

/// Earlier Windows builds stored `\\\\?\\C:\\...` paths for projects that were
/// not resolved through git, so one directory could be two projects. Runs at
/// every start on Windows; once the paths are normalized it is one SELECT.
pub fn normalize_windows_project_paths() {
    let result = try_connection()
        .and_then(|conn| rekey_projects(&conn, crate::platform::normalize_project_path));
    let moved = match result {
        Ok(moved) => moved,
        Err(error) => {
            eprintln!("[migrate] project path normalization failed: {error}");
            return;
        }
    };
    let projects = grove_dir().join("projects");
    for (old_key, new_key) in moved {
        if let Err(error) = std::fs::rename(projects.join(&old_key), projects.join(&new_key)) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[migrate] could not move project data {old_key}: {error}");
            }
        }
    }
}

pub fn migrate_config_agent_command_ids() {
    let Some(name) = crate::storage::config::load_config().acp.agent_command else {
        return;
    };
    let canon = crate::storage::installed_agents::canonicalize_agent_id(&name);
    if canon == name {
        return;
    }
    let saved = crate::storage::config::edit_config().and_then(|mut config| {
        config.acp.agent_command = Some(canon);
        config.save()
    });
    match saved {
        Ok(_) => eprintln!("  [migrate] config.toml: agent_command(s) canonicalized"),
        Err(e) => eprintln!("[migrate] config agent_command canonicalize failed: {}", e),
    }
}

pub fn migrate_review_to_sqlite() {
    let projects_dir = grove_dir().join("projects");
    if !projects_dir.exists() {
        return;
    }
    let entries = match std::fs::read_dir(&projects_dir) {
        Ok(e) => e,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let project_dir = entry.path();
        if !project_dir.is_dir() {
            continue;
        }
        let project_key = entry.file_name().to_string_lossy().to_string();
        let tasks_dir = project_dir.join("tasks");
        if !tasks_dir.exists() {
            continue;
        }
        let task_entries = match std::fs::read_dir(&tasks_dir) {
            Ok(e) => e,
            Err(_) => continue,
        };

        for task_entry in task_entries.flatten() {
            let task_dir = task_entry.path();
            if !task_dir.is_dir() {
                continue;
            }
            let review_path = task_dir.join("review.json");
            if !review_path.exists() {
                continue;
            }
            let task_id = task_entry.file_name().to_string_lossy().to_string();

            let content = match std::fs::read_to_string(&review_path) {
                Ok(c) => c,
                Err(_) => continue,
            };

            let raw: serde_json::Value = match serde_json::from_str(&content) {
                Ok(v) => v,
                Err(_) => continue,
            };

            let comments_array = raw.get("comments").and_then(|c| c.as_array());
            let comments_array = match comments_array {
                Some(a) => a,
                None => continue,
            };

            let conn = connection();

            for comment_val in comments_array {
                let id = comment_val.get("id").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let author = comment_val
                    .get("author")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let (agent, role) = super::comments::parse_author_to_agent_role(author);
                let comment_type_str = comment_val
                    .get("comment_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("inline");
                let status_str = comment_val
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("open");

                let file_path = comment_val.get("file_path").and_then(|v| v.as_str());
                let side = comment_val.get("side").and_then(|v| v.as_str());
                let start_line = comment_val
                    .get("start_line")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as u32);
                let end_line = comment_val
                    .get("end_line")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as u32);
                let content = comment_val
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let timestamp = comment_val
                    .get("timestamp")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let anchor_text = comment_val.get("anchor_text").and_then(|v| v.as_str());

                let result = conn.execute(
                    "INSERT OR IGNORE INTO review_comments
                     (id, project_key, task_id, comment_type, file_path, side, start_line, end_line, content, agent, model_name, role, timestamp, status, anchor_text)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                    params![
                        id,
                        project_key,
                        task_id,
                        comment_type_str,
                        file_path,
                        side,
                        start_line,
                        end_line,
                        content,
                        agent,
                        "",
                        role,
                        timestamp,
                        status_str,
                        anchor_text,
                    ],
                );

                if result.is_ok() {
                    // Iterate replies from raw JSON
                    if let Some(replies_arr) = comment_val.get("replies").and_then(|r| r.as_array())
                    {
                        for reply_val in replies_arr {
                            let reply_id =
                                reply_val.get("id").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                            let reply_author = reply_val
                                .get("author")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let (r_agent, r_role) =
                                super::comments::parse_author_to_agent_role(reply_author);
                            let reply_content = reply_val
                                .get("content")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let reply_timestamp = reply_val
                                .get("timestamp")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let _ = conn.execute(
                                "INSERT OR IGNORE INTO review_replies
                                 (id, comment_id, project_key, task_id, content, agent, model_name, role, timestamp)
                                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                                params![
                                    reply_id,
                                    id,
                                    project_key,
                                    task_id,
                                    reply_content,
                                    r_agent,
                                    "",
                                    r_role,
                                    reply_timestamp,
                                ],
                            );
                        }
                    }
                }
            }

            // Rename the source file so a future re-run of this migration won't
            // re-import stale data and shadow newer SQLite-era comments. INSERT OR
            // IGNORE already protects against duplicate ids, but a rename makes the
            // one-shot intent explicit. Log on failure (read-only fs / permission)
            // so the operator can clean it up — silent failure was hiding real
            // breakage.
            let target = review_path.with_extension("json.migrated");
            if let Err(e) = std::fs::rename(&review_path, &target) {
                eprintln!(
                    "  [migrate] failed to rename {} → {}: {}",
                    review_path.display(),
                    target.display(),
                    e
                );
            }
        }
    }
}

// ============================================================================
// Prune legacy files (grove migrate --prune)
// ============================================================================

/// Remove legacy files that have been migrated to SQLite.
/// Only runs when storage_version is already at current version (migration completed).
pub fn prune_legacy_files() {
    // Ensure DB is initialized
    let _ = connection();

    let config = super::config::load_config();
    if config.storage_version.as_deref() != Some(CURRENT_STORAGE_VERSION) {
        eprintln!(
            "Storage version is {:?}, not {}. Run `grove` first to migrate, then prune.",
            config.storage_version, CURRENT_STORAGE_VERSION
        );
        return;
    }

    let grove = grove_dir();
    let mut removed = 0u32;

    // taskgroups.toml
    let p = grove.join("taskgroups.toml");
    if p.exists() {
        std::fs::remove_file(&p).ok();
        eprintln!("  removed taskgroups.toml");
        removed += 1;
    }

    // ai/providers.json, ai/audio.json
    for name in &["providers.json", "audio.json"] {
        let p = grove.join("ai").join(name);
        if p.exists() {
            std::fs::remove_file(&p).ok();
            eprintln!("  removed ai/{}", name);
            removed += 1;
        }
    }

    // skills/*.toml (agents, sources, manifest, installed)
    for name in &[
        "agents.toml",
        "sources.toml",
        "manifest.toml",
        "installed.toml",
    ] {
        let p = grove.join("skills").join(name);
        if p.exists() {
            std::fs::remove_file(&p).ok();
            eprintln!("  removed skills/{}", name);
            removed += 1;
        }
    }

    // projects/*/{project.toml, ai/audio.json, review/, ai/<task>/, tasks/<task>/review.json[.migrated], tasks.toml, archived.toml}
    let projects_dir = grove.join("projects");
    if projects_dir.exists() {
        let mut project_removed = 0u32;
        let mut review_files_removed = 0u32;
        let mut review_dirs_removed = 0u32;
        let mut ai_task_dirs_removed = 0u32;
        if let Ok(entries) = std::fs::read_dir(&projects_dir) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir.is_dir() {
                    continue;
                }
                let toml_path = dir.join("project.toml");
                if toml_path.exists() {
                    std::fs::remove_file(&toml_path).ok();
                    project_removed += 1;
                }

                // v2.4: tasks.toml + archived.toml → SQLite
                for name in &["tasks.toml", "archived.toml"] {
                    let p = dir.join(name);
                    if p.exists() {
                        std::fs::remove_file(&p).ok();
                        project_removed += 1;
                    }
                }

                let audio_path = dir.join("ai").join("audio.json");
                if audio_path.exists() {
                    std::fs::remove_file(&audio_path).ok();
                    project_removed += 1;
                }

                // v2.3: per-task review.json (and rename trail) — comments now
                // live in SQLite, the on-disk copies are dust.
                let tasks_dir = dir.join("tasks");
                if tasks_dir.exists() {
                    if let Ok(task_entries) = std::fs::read_dir(&tasks_dir) {
                        for task_entry in task_entries.flatten() {
                            let task_dir = task_entry.path();
                            if !task_dir.is_dir() {
                                continue;
                            }
                            for name in &["review.json", "review.json.migrated"] {
                                let p = task_dir.join(name);
                                if p.exists() {
                                    std::fs::remove_file(&p).ok();
                                    review_files_removed += 1;
                                }
                            }
                        }
                    }
                }

                // Older formats: standalone review/<task>.json directory and the
                // pre-2.0 ai/<task>/ per-task review folders. Both fully
                // superseded by SQLite as of v2.3.
                let legacy_review_dir = dir.join("review");
                if legacy_review_dir.exists() {
                    std::fs::remove_dir_all(&legacy_review_dir).ok();
                    review_dirs_removed += 1;
                }
                let ai_dir = dir.join("ai");
                if ai_dir.exists() {
                    if let Ok(ai_entries) = std::fs::read_dir(&ai_dir) {
                        for ai_entry in ai_entries.flatten() {
                            let p = ai_entry.path();
                            // Skip files (e.g. audio.json above); only legacy
                            // per-task subdirs.
                            if p.is_dir() {
                                std::fs::remove_dir_all(&p).ok();
                                ai_task_dirs_removed += 1;
                            }
                        }
                    }
                }
            }
        }
        if project_removed > 0 {
            eprintln!(
                "  removed {} project.toml/audio.json files from project dirs",
                project_removed
            );
            removed += project_removed;
        }
        if review_files_removed > 0 {
            eprintln!(
                "  removed {} per-task review.json files (now in SQLite)",
                review_files_removed
            );
            removed += review_files_removed;
        }
        if review_dirs_removed > 0 {
            eprintln!(
                "  removed {} legacy review/ directories",
                review_dirs_removed
            );
            removed += review_dirs_removed;
        }
        if ai_task_dirs_removed > 0 {
            eprintln!(
                "  removed {} legacy ai/<task>/ directories",
                ai_task_dirs_removed
            );
            removed += ai_task_dirs_removed;
        }
    }

    if removed > 0 {
        eprintln!("Pruned {} legacy files.", removed);
        eprintln!(
            "Note: per-task chats.toml is preserved as a recovery backup \
             after the v2.4 chat migration; remove manually if no longer \
             needed."
        );
    } else {
        eprintln!("No legacy files to prune.");
        eprintln!(
            "(Note: per-task chats.toml is preserved by design as a recovery \
             backup; it is not pruned automatically.)"
        );
    }
}

fn task_group_slots_empty() -> bool {
    let conn = connection();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM task_group_slots", [], |row| {
            row.get(0)
        })
        .unwrap_or(0);
    count == 0
}

/// v2.5 → v2.6 schema migration for `installed_agents`.
///
/// Pre-2.6 schema: one row per (agent, install_method) with flat columns
/// (`version`, `install_method`, `install_path`, `status`, `failure_reason`,
/// `args_override`, `env_override`, `launch_mode`, `hidden`, `installed_at`,
/// `updated_at`).
///
/// Post-2.6 schema: one row per agent (multi-installation via JSON column).
///
/// Detection: probe `sqlite_master` for the old `version` column. If found,
/// do the rename-recreate-copy-drop dance inside one transaction so a crash
/// can't leave half-migrated state.
///
/// Idempotent: if the table is already in the new shape (post-init, fresh
/// install), this is a no-op.
pub fn migrate_installed_agents_to_v26() -> Result<()> {
    let conn = connection();

    // Detect: does the table have the old-shape `version` column?
    let table_sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='installed_agents'",
            [],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or(None);
    let Some(sql) = table_sql else {
        // Table doesn't exist yet — init_schema will create it in the new
        // shape. Nothing to migrate.
        return Ok(());
    };
    // The new schema doesn't have a top-level `version` column; the old one
    // did. Use that as the discriminator. (We could also check `installations`
    // is present, but absence-of-old is the safer test since both have other
    // columns in common.)
    if !sql.contains("version") || sql.contains("installations") {
        // Already migrated (or fresh new-shape table) — done.
        return Ok(());
    }

    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "ALTER TABLE installed_agents RENAME TO installed_agents_v25;
         CREATE TABLE installed_agents (
             id                        TEXT PRIMARY KEY,
             installations             TEXT NOT NULL,
             selected_install_method   TEXT NOT NULL,
             args_override             TEXT NOT NULL DEFAULT '[]',
             env_override              TEXT NOT NULL DEFAULT '{}',
             hidden                    INTEGER NOT NULL DEFAULT 0,
             created_at                TEXT NOT NULL,
             updated_at                TEXT NOT NULL
         );",
    )?;

    let mut stmt = tx.prepare(
        "SELECT id, version, install_method, install_path, status, failure_reason,
                args_override, env_override, launch_mode, hidden, installed_at, updated_at
         FROM installed_agents_v25",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,         // id
                r.get::<_, String>(1)?,         // version
                r.get::<_, String>(2)?,         // install_method
                r.get::<_, Option<String>>(3)?, // install_path
                r.get::<_, String>(4)?,         // status
                r.get::<_, Option<String>>(5)?, // failure_reason
                r.get::<_, Option<String>>(6)?, // args_override (JSON)
                r.get::<_, Option<String>>(7)?, // env_override (JSON)
                r.get::<_, String>(8)?,         // launch_mode
                r.get::<_, i64>(9)?,            // hidden
                r.get::<_, String>(10)?,        // installed_at
                r.get::<_, String>(11)?,        // updated_at
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut migrated = 0u32;
    for (
        id,
        version,
        install_method,
        install_path,
        status,
        failure_reason,
        args_override,
        env_override,
        _launch_mode,
        hidden,
        installed_at,
        updated_at,
    ) in rows
    {
        // Map old (single install) → new (single-installation array).
        let legacy_installation = serde_json::json!({
            "method": install_method,
            "version": version,
            "install_path": install_path,
            "status": status,
            "failure_reason": failure_reason,
            "installed_at": installed_at,
        });

        // The legacy `launch_mode` is ignored: terminal launch mode is gone
        // and every agent launches over ACP.
        let selected_method = install_method.clone();
        let mut installations = vec![legacy_installation];

        // Auto-add an Npx channel for `claude-acp` and `codex-acp` if the
        // user had a row for the legacy id at all. Reason: pre-refactor
        // these were the two most common ACP agents; their Npx packages
        // (`@agentclientprotocol/claude-agent-acp`, `@zed-industries/codex-acp`)
        // are the official ones and work out of the box. Seeding them
        // here means any user who had a working pre-v2.6 setup ends up
        // with at least one launchable channel even if their old install
        // method (e.g. terminal-only) doesn't auto-resolve. Version left
        // empty so `pin_package_version` invokes `npx <pkg>` without a
        // version pin — npx fetches the latest on first run.
        let needs_npx_seed = (id == "claude-acp" || id == "codex-acp")
            && installations
                .iter()
                .all(|inst| inst.get("method").and_then(|m| m.as_str()) != Some("npx"));
        if needs_npx_seed {
            installations.push(serde_json::json!({
                "method": "npx",
                "version": "",
                "install_path": serde_json::Value::Null,
                "status": "installed",
                "failure_reason": serde_json::Value::Null,
                "installed_at": installed_at,
            }));
        }
        let installations_json =
            serde_json::to_string(&installations).unwrap_or_else(|_| "[]".to_string());
        let args_override = args_override.unwrap_or_else(|| "[]".to_string());
        let env_override = env_override.unwrap_or_else(|| "{}".to_string());

        tx.execute(
            "INSERT INTO installed_agents
                (id, installations, selected_install_method,
                 args_override, env_override, hidden, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                installations_json,
                selected_method,
                args_override,
                env_override,
                hidden,
                installed_at,
                updated_at,
            ],
        )?;
        migrated += 1;
    }

    tx.execute_batch("DROP TABLE installed_agents_v25;")?;
    tx.commit()?;
    eprintln!(
        "  [migrate] installed_agents v2.5→v2.6: migrated {} row(s)",
        migrated
    );
    Ok(())
}

pub fn migrate_v20_fix_empty_slots() -> bool {
    if !task_group_slots_empty() {
        return false;
    }
    eprintln!("Fixing empty task_group_slots (v2.0 bug)...");
    if let Err(e) = super::taskgroups::ensure_system_groups() {
        eprintln!(
            "[warning] migrate_v20_fix_empty_slots: ensure_system_groups failed: {}",
            e
        );
    }
    true
}

#[cfg(test)]
mod tests {
    /// Old rows held the session's running cost; each turn gets its own part.
    #[test]
    fn turn_cost_backfill_splits_cumulative_session_cost() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        super::create_schema(&conn).unwrap();
        conn.execute_batch("ALTER TABLE chat_token_usage DROP COLUMN turn_cost;")
            .unwrap();
        // chat-a: 1.0 → 1.5 → 4.0, then a new agent session restarts at 0.5.
        // chat-b reports nothing.
        for (chat, end_ts, cost) in [
            ("chat-a", 10, Some(1.0)),
            ("chat-a", 20, Some(1.5)),
            ("chat-a", 30, Some(4.0)),
            ("chat-a", 40, Some(0.5)),
            ("chat-b", 15, None),
        ] {
            conn.execute(
                "INSERT INTO chat_token_usage (project_key, task_id, chat_id, agent,
                     input_tokens, output_tokens, total_tokens, start_ts, end_ts, cost_amount)
                 VALUES ('p', 't', ?1, 'claude', 1, 1, 2, ?2, ?2, ?3)",
                rusqlite::params![chat, end_ts, cost],
            )
            .unwrap();
        }
        super::add_turn_cost_column(&conn).unwrap();
        super::add_turn_cost_column(&conn).unwrap();
        let costs: Vec<Option<f64>> = conn
            .prepare("SELECT turn_cost FROM chat_token_usage ORDER BY chat_id, end_ts")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|row| row.unwrap())
            .collect();
        assert_eq!(
            costs,
            vec![Some(1.0), Some(0.5), Some(2.5), Some(0.5), None]
        );
    }

    /// A failed migration must not leave the connection inside a transaction.
    #[test]
    fn turn_cost_migration_failure_rolls_back() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE chat_token_usage (id INTEGER PRIMARY KEY);")
            .unwrap();
        assert!(super::add_turn_cost_column(&conn).is_err());
        assert!(conn.is_autocommit());
        let columns: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('chat_token_usage') WHERE name = 'turn_cost'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(columns, 0);
    }

    #[test]
    fn buddy_schema_is_idempotent_on_fresh_database() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        super::create_schema(&conn).unwrap();
        super::create_schema(&conn).unwrap();
        for table in ["buddies", "buddy_segments", "buddy_delegations"] {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
        }
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM pragma_table_info('connects') WHERE name='buddy_id'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='ix_buddy_delegations_buddy'", [], |r| r.get::<_,i64>(0)).unwrap(), 1);
    }

    #[test]
    fn buddy_migration_preserves_existing_connect_and_later_binding() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connects (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL,
                domain TEXT NOT NULL DEFAULT 'feishu', enabled INTEGER NOT NULL DEFAULT 1,
                adapter_config_json TEXT NOT NULL DEFAULT '{}', app_id TEXT NOT NULL, app_secret TEXT NOT NULL,
                project_id TEXT NOT NULL, task_id TEXT NOT NULL, session_id TEXT NOT NULL,
                bound_chat_id TEXT, bound_user_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
             );
             INSERT INTO connects (id,name,platform,app_id,app_secret,project_id,task_id,session_id,created_at,updated_at)
             VALUES ('old','Existing','feishu','','','project','task','chat',10,20);"
        ).unwrap();
        super::create_schema(&conn).unwrap();
        let row = || {
            conn.query_row("SELECT project_id,task_id,session_id,created_at,updated_at,buddy_id FROM connects WHERE id='old'", [], |r| {
            Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?,r.get::<_,Option<String>>(5)?))
        }).unwrap()
        };
        assert_eq!(
            row(),
            ("project".into(), "task".into(), "chat".into(), 10, 20, None)
        );
        conn.execute("UPDATE connects SET buddy_id='buddy' WHERE id='old'", [])
            .unwrap();
        super::create_schema(&conn).unwrap();
        assert_eq!(
            row(),
            (
                "project".into(),
                "task".into(),
                "chat".into(),
                10,
                20,
                Some("buddy".into())
            )
        );
    }

    /// Reopening runs the migrations again, so a stray thread that closed a
    /// test's database would also rewrite its rows.
    #[test]
    fn a_thread_without_a_folder_leaves_a_tests_database_open() {
        let _lock = super::test_lock().blocking_lock();
        let temp = tempfile::tempdir().unwrap();
        crate::storage::set_grove_dir_override(Some(temp.path().to_path_buf()));
        super::connection()
            .execute_batch("CREATE TEMP TABLE still_open (id INTEGER)")
            .unwrap();
        let stray = std::thread::spawn(|| {
            drop(super::connection());
            crate::storage::grove_dir()
        });
        let elsewhere = stray.join().unwrap();
        assert!(elsewhere.starts_with(std::env::temp_dir()), "{elsewhere:?}");
        // A temporary table is gone once its connection is closed.
        super::connection()
            .execute("INSERT INTO still_open VALUES (1)", [])
            .unwrap();
        crate::storage::set_grove_dir_override(None);
    }

    #[test]
    fn connection_open_failure_can_be_retried() {
        let _lock = super::test_lock().blocking_lock();
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("grove.db");
        std::fs::create_dir(&database).unwrap();

        struct ResetDatabase;
        impl Drop for ResetDatabase {
            fn drop(&mut self) {
                super::DB.lock().unwrap().take();
                crate::storage::set_grove_dir_override(None);
            }
        }
        crate::storage::set_grove_dir_override(Some(temp.path().to_path_buf()));
        let _reset = ResetDatabase;

        for _ in 0..2 {
            let error = super::try_connection().err().expect("Open must fail");
            assert!(error.to_string().contains(&database.display().to_string()));
        }
        assert!(!super::DB.is_poisoned());

        std::fs::remove_dir(&database).unwrap();
        let conn = super::try_connection().unwrap();
        assert_eq!(
            conn.query_row("SELECT 1", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn v1_session_timestamp_migration_backfills_once_and_preserves_clears() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("grove.db");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE session (
                session_id TEXT PRIMARY KEY, project TEXT NOT NULL, task_id TEXT NOT NULL,
                title TEXT NOT NULL, agent TEXT NOT NULL, acp_session_id TEXT, duty TEXT,
                created_at TEXT NOT NULL, launch_mode TEXT NOT NULL DEFAULT 'acp', archived_at TEXT
             );
             INSERT INTO session (session_id, project, task_id, title, agent, created_at)
             VALUES ('chat', 'project', 'task', 'Title', 'test', '2026-10-27T08:00:00Z');",
        )
        .unwrap();
        drop(conn);
        let conn = super::open_at(&path).unwrap();
        let timestamp = || {
            conn.query_row(
                "SELECT updated_at FROM session WHERE session_id = 'chat'",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap()
        };
        assert_eq!(timestamp().as_deref(), Some("2026-10-27T08:00:00Z"));
        conn.execute(
            "UPDATE session SET updated_at = NULL WHERE session_id = 'chat'",
            [],
        )
        .unwrap();
        assert_eq!(timestamp(), None);
        drop(conn);
        let reopened = super::open_at(&path).unwrap();
        assert_eq!(
            reopened
                .query_row(
                    "SELECT updated_at FROM session WHERE session_id = 'chat'",
                    [],
                    |row| row.get::<_, Option<String>>(0)
                )
                .unwrap(),
            None
        );
    }

    #[test]
    fn traex_ids_move_onto_trae() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("grove.db");
        let conn = super::open_at(&path).unwrap();
        conn.execute_batch(
            "INSERT INTO installed_agents (id, installations, selected_install_method, created_at, updated_at)
             VALUES ('traex', '[]', 'external', 't', 't');
             INSERT INTO session (session_id, project, task_id, title, agent, created_at)
             VALUES ('chat', 'project', 'task', 'Title', 'traex', 't');
             INSERT INTO custom_agent (id, name, base_agent, agent_config_json, created_at, updated_at)
             VALUES ('persona', 'P', 'traex', '{\"source\":\"config\",\"agent_id\":\"traex\"}', 't', 't');",
        )
        .unwrap();
        drop(conn);

        let conn = super::open_at(&path).unwrap();
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM installed_agents")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(|row| row.unwrap())
            .collect();
        assert_eq!(ids, vec!["traecli".to_string()]);
        let one = |sql: &str| {
            conn.query_row(sql, [], |row| row.get::<_, String>(0))
                .unwrap()
        };
        assert_eq!(one("SELECT agent FROM session"), "traecli");
        assert_eq!(one("SELECT base_agent FROM custom_agent"), "traecli");
        assert_eq!(
            one("SELECT json_extract(agent_config_json, '$.agent_id') FROM custom_agent"),
            "traecli"
        );

        // Both installed: Trae's record stays, TraeX's goes, and what was set
        // only on TraeX's carries over.
        conn.execute_batch(
            "UPDATE installed_agents SET env_override = '{\"A\":\"trae\"}' WHERE id = 'traecli';
             INSERT INTO installed_agents (id, installations, selected_install_method,
                 args_override, env_override, auto_update, hidden, created_at, updated_at)
             VALUES ('traex', '[]', 'npx', '[\"--x\"]', '{\"A\":\"traex\"}', 0, 1, 't', 't');",
        )
        .unwrap();
        drop(conn);
        let conn = super::open_at(&path).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT group_concat(id || ':' || selected_install_method || ':' || args_override
                     || ':' || env_override || ':' || auto_update || ':' || hidden)
                 FROM installed_agents",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "traecli:external:[\"--x\"]:{\"A\":\"trae\"}:0:0"
        );
    }

    use super::*;

    // Shared with other DB-touching test modules via `test_lock` above.

    /// RAII guard that restores HOME on drop (including panic unwind).
    struct HomeGuard(String);
    impl Drop for HomeGuard {
        fn drop(&mut self) {
            std::env::set_var("HOME", &self.0);
        }
    }

    /// Dry-run migration test: copies real ~/.grove/ to a temp dir,
    /// runs migration there, and compares old file data vs new SQLite data.
    ///
    /// Run with: cargo test storage::database::tests::dry_run_migration -- --nocapture
    #[test]
    fn dry_run_migration() {
        let _env_guard = test_lock().blocking_lock();
        let real_grove = dirs::home_dir().unwrap().join(".grove");
        if !real_grove.exists() {
            eprintln!("[skip] No ~/.grove/ found, nothing to test");
            return;
        }

        // 1. Copy ~/.grove/ to temp dir
        let temp = std::env::temp_dir().join(format!("grove-migrate-test-{}", std::process::id()));
        let temp_grove = temp.join(".grove");
        if temp_grove.exists() {
            std::fs::remove_dir_all(&temp_grove).unwrap();
        }
        copy_dir_recursive(&real_grove, &temp_grove);
        eprintln!("[dry-run] Copied ~/.grove/ → {}", temp_grove.display());

        // Delete any existing grove.db in the copy (start fresh)
        let _ = std::fs::remove_file(temp_grove.join("grove.db"));
        let _ = std::fs::remove_file(temp_grove.join("grove.db-wal"));
        let _ = std::fs::remove_file(temp_grove.join("grove.db-shm"));

        // 2. Read old data from files (before migration)
        let old_projects = read_old_projects(&temp_grove);
        let old_taskgroups = read_old_taskgroups(&temp_grove);
        let old_providers = read_old_providers(&temp_grove);
        let old_audio_global = read_old_audio_global(&temp_grove);
        let old_skills_agents = read_old_skills_agents(&temp_grove);

        eprintln!("[dry-run] Old data loaded:");
        eprintln!("  projects: {}", old_projects.len());
        eprintln!("  taskgroups: {}", old_taskgroups);
        eprintln!("  providers: {}", old_providers);
        eprintln!("  audio_global: {}", old_audio_global);
        eprintln!("  skills_agents: {}", old_skills_agents);

        // 3. Override HOME and run migration (RAII guard restores on panic)
        let _home_guard = HomeGuard(std::env::var("HOME").unwrap_or_default());
        std::env::set_var("HOME", &temp);

        // Force DB to re-open at new location
        migrate_from_files();

        // 4. Read new data from SQLite
        let conn = connection();
        let new_projects: i64 = conn
            .query_row("SELECT COUNT(*) FROM projects", [], |r| r.get(0))
            .unwrap_or(0);
        let new_task_groups: i64 = conn
            .query_row("SELECT COUNT(*) FROM task_groups", [], |r| r.get(0))
            .unwrap_or(0);
        let new_task_group_slots: i64 = conn
            .query_row("SELECT COUNT(*) FROM task_group_slots", [], |r| r.get(0))
            .unwrap_or(0);
        let new_providers: i64 = conn
            .query_row("SELECT COUNT(*) FROM ai_providers", [], |r| r.get(0))
            .unwrap_or(0);
        let new_audio: i64 = conn
            .query_row("SELECT COUNT(*) FROM audio_config", [], |r| r.get(0))
            .unwrap_or(0);
        let new_audio_terms: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM audio_terms WHERE project_hash IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let new_skill_agents: i64 = conn
            .query_row("SELECT COUNT(*) FROM skill_agents", [], |r| r.get(0))
            .unwrap_or(0);
        let new_skill_sources: i64 = conn
            .query_row("SELECT COUNT(*) FROM skill_sources", [], |r| r.get(0))
            .unwrap_or(0);
        let new_skill_manifest: i64 = conn
            .query_row("SELECT COUNT(*) FROM skill_manifest", [], |r| r.get(0))
            .unwrap_or(0);
        let new_skill_installed: i64 = conn
            .query_row("SELECT COUNT(*) FROM skill_installed", [], |r| r.get(0))
            .unwrap_or(0);
        drop(conn);

        eprintln!("\n[dry-run] New SQLite data:");
        eprintln!("  projects: {}", new_projects);
        eprintln!("  task_groups: {}", new_task_groups);
        eprintln!("  task_group_slots: {}", new_task_group_slots);
        eprintln!("  ai_providers: {}", new_providers);
        eprintln!("  audio_config: {}", new_audio);
        eprintln!("  audio_terms (global): {}", new_audio_terms);
        eprintln!("  skill_agents: {}", new_skill_agents);
        eprintln!("  skill_sources: {}", new_skill_sources);
        eprintln!("  skill_manifest: {}", new_skill_manifest);
        eprintln!("  skill_installed: {}", new_skill_installed);

        // 5. Verify counts match
        eprintln!("\n[dry-run] Verification:");
        assert_eq!(
            new_projects,
            old_projects.len() as i64,
            "projects count mismatch"
        );
        eprintln!("  ✓ projects: {} == {}", new_projects, old_projects.len());

        // Verify project data integrity (spot check: paths should all be present)
        {
            let conn2 = connection();
            let mut stmt = conn2.prepare("SELECT path FROM projects").unwrap();
            let db_paths: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect();
            for old_path in &old_projects {
                assert!(
                    db_paths.contains(old_path),
                    "Missing project path in SQLite: {}",
                    old_path
                );
            }
            eprintln!("  ✓ all project paths present in SQLite");
        } // conn2 dropped here before HOME restore

        // Verify original files are untouched (no .bak renaming)
        if !old_projects.is_empty() {
            let originals_intact = std::fs::read_dir(temp_grove.join("projects"))
                .ok()
                .map(|entries| {
                    entries
                        .flatten()
                        .any(|e| e.path().join("project.toml").exists())
                })
                .unwrap_or(false);
            assert!(originals_intact, "Original files should be untouched");
            eprintln!("  ✓ original files untouched");
        }

        eprintln!("\n[dry-run] ✓ Migration looks correct!");

        // 6. Clean up — HOME restored automatically by _home_guard drop
        drop(_home_guard);
        let _ = std::fs::remove_dir_all(&temp);
        eprintln!("[dry-run] Temp dir cleaned up");
    }

    // --- Helpers to read old file-based data ---

    fn read_old_projects(grove: &std::path::Path) -> Vec<String> {
        let projects_dir = grove.join("projects");
        if !projects_dir.exists() {
            return vec![];
        }
        let mut paths = vec![];
        if let Ok(entries) = std::fs::read_dir(&projects_dir) {
            for entry in entries.flatten() {
                let toml_path = entry.path().join("project.toml");
                if toml_path.exists() {
                    if let Ok(content) = std::fs::read_to_string(&toml_path) {
                        if let Ok(val) = toml::from_str::<toml::Value>(&content) {
                            if let Some(p) = val.get("path").and_then(|v| v.as_str()) {
                                paths.push(p.to_string());
                            }
                        }
                    }
                }
            }
        }
        paths
    }

    fn read_old_taskgroups(grove: &std::path::Path) -> String {
        let path = grove.join("taskgroups.toml");
        if !path.exists() {
            return "no file".to_string();
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(val) = toml::from_str::<toml::Value>(&content) {
                let groups = val
                    .get("groups")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let slots: usize = val
                    .get("groups")
                    .and_then(|v| v.as_array())
                    .map(|groups| {
                        groups
                            .iter()
                            .map(|g| {
                                g.get("slots")
                                    .and_then(|s| s.as_array())
                                    .map(|a| a.len())
                                    .unwrap_or(0)
                            })
                            .sum()
                    })
                    .unwrap_or(0);
                return format!("{} groups, {} slots", groups, slots);
            }
        }
        "parse error".to_string()
    }

    fn read_old_providers(grove: &std::path::Path) -> String {
        let path = grove.join("ai").join("providers.json");
        if !path.exists() {
            return "no file".to_string();
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                let count = val
                    .get("providers")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                return format!("{} providers", count);
            }
        }
        "parse error".to_string()
    }

    fn read_old_audio_global(grove: &std::path::Path) -> String {
        let path = grove.join("ai").join("audio.json");
        if !path.exists() {
            return "no file".to_string();
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                let terms: usize = val
                    .get("preferred_terms")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0)
                    + val
                        .get("forbidden_terms")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0)
                    + val
                        .get("replacements")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0);
                return format!("exists, {} terms", terms);
            }
        }
        "parse error".to_string()
    }

    fn read_old_skills_agents(grove: &std::path::Path) -> String {
        let path = grove.join("skills").join("agents.toml");
        if !path.exists() {
            return "no file".to_string();
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(val) = toml::from_str::<toml::Value>(&content) {
                let custom = val
                    .get("custom_agents")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let overrides = val
                    .get("builtin_overrides")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                return format!("{} custom, {} overrides", custom, overrides);
            }
        }
        "parse error".to_string()
    }

    fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) {
        std::fs::create_dir_all(dst).unwrap();
        for entry in std::fs::read_dir(src).unwrap().flatten() {
            let src_path = entry.path();
            let dst_path = dst.join(entry.file_name());
            if src_path.is_dir() {
                // Skip skills/repos (can be huge)
                if entry.file_name() == "repos" {
                    continue;
                }
                copy_dir_recursive(&src_path, &dst_path);
            } else {
                let _ = std::fs::copy(&src_path, &dst_path);
            }
        }
    }

    #[test]
    fn rekey_moves_every_reference_to_the_normalized_key() {
        use crate::storage::workspace::project_hash;

        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE projects (hash TEXT PRIMARY KEY, path TEXT);
             CREATE TABLE tasks (project TEXT, id TEXT, worktree_path TEXT,
                                 PRIMARY KEY (project, id));
             CREATE TABLE notes (project_key TEXT, task_id TEXT, FOREIGN KEY (project_key, task_id)
                                 REFERENCES tasks(project, id) ON DELETE CASCADE);
             CREATE TABLE links (project TEXT, linked_project_id TEXT);
             PRAGMA foreign_keys = ON;",
        )
        .unwrap();
        let verbatim = r"\\?\C:\repo";
        let clean = "C:/repo";
        let (old, new) = (project_hash(verbatim), project_hash(clean));
        let other = project_hash("D:/other");
        conn.execute("INSERT INTO projects VALUES (?1, ?2)", [&old, verbatim])
            .unwrap();
        conn.execute("INSERT INTO projects VALUES (?1, 'D:/other')", [&other])
            .unwrap();
        conn.execute(
            "INSERT INTO tasks VALUES (?1, 'local', ?2)",
            [&old, verbatim],
        )
        .unwrap();
        conn.execute("INSERT INTO notes VALUES (?1, 'local')", [&old])
            .unwrap();
        conn.execute("INSERT INTO links VALUES (?1, ?2)", [&other, &old])
            .unwrap();

        let normalize = |path: &str| path.trim_start_matches(r"\\?\").replace('\\', "/");
        let moved = rekey_projects(&conn, normalize).unwrap();
        assert_eq!(moved, vec![(old.clone(), new.clone())]);

        let path: String = conn
            .query_row("SELECT path FROM projects WHERE hash = ?1", [&new], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(path, clean);
        let (task_project, worktree): (String, String) = conn
            .query_row("SELECT project, worktree_path FROM tasks", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((task_project, worktree), (new.clone(), clean.to_string()));
        let note: String = conn
            .query_row("SELECT project_key FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(note, new);
        let linked: String = conn
            .query_row("SELECT linked_project_id FROM links", [], |row| row.get(0))
            .unwrap();
        assert_eq!(linked, new);

        // Nothing left to do, and an occupied target is not merged.
        assert!(rekey_projects(&conn, normalize).unwrap().is_empty());
        conn.execute("INSERT INTO projects VALUES (?1, ?2)", [&old, verbatim])
            .unwrap();
        assert!(rekey_projects(&conn, normalize).unwrap().is_empty());
    }
}

pub fn migrate_audio_to_config_toml() {
    let conn = connection();
    // Check if audio_config table exists
    let table_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='audio_config'",
            [],
            |r| r.get::<_, i32>(0),
        )
        .unwrap_or(0)
        > 0;
    if !table_exists {
        return;
    }

    // Read audio_config values if row exists
    let db_audio = conn.query_row(
        "SELECT enabled, transcribe_provider, toggle_shortcut, push_to_talk_key, \
         max_duration, min_duration, revise_enabled, revise_provider, revise_prompt, \
         preferred_languages, ptt_activation_delay_ms \
         FROM audio_config WHERE id = 1",
        [],
        |row| {
            let enabled: i32 = row.get(0)?;
            let transcribe_provider: String = row.get(1)?;
            let toggle_shortcut: String = row.get(2)?;
            let push_to_talk_key: String = row.get(3)?;
            let max_duration: u32 = row.get(4)?;
            let min_duration: u32 = row.get(5)?;
            let revise_enabled: i32 = row.get(6)?;
            let revise_provider: String = row.get(7)?;
            let revise_prompt: String = row.get(8)?;
            let preferred_languages_json: String = row.get(9)?;
            let ptt_activation_delay_ms: u32 = row.get(10)?;

            let preferred_languages: Vec<String> =
                serde_json::from_str(&preferred_languages_json).unwrap_or_default();

            Ok((
                enabled != 0,
                transcribe_provider,
                toggle_shortcut,
                push_to_talk_key,
                max_duration,
                min_duration,
                revise_enabled != 0,
                revise_provider,
                revise_prompt,
                preferred_languages,
                ptt_activation_delay_ms,
            ))
        },
    );

    if let Ok((
        enabled,
        transcribe_provider,
        toggle_shortcut,
        push_to_talk_key,
        max_duration,
        min_duration,
        revise_enabled,
        revise_provider,
        revise_prompt_global,
        preferred_languages,
        ptt_activation_delay_ms,
    )) = db_audio
    {
        let saved = super::config::edit_config().and_then(|mut config| {
            config.audio.enabled = enabled;
            config.audio.transcribe_provider = transcribe_provider;
            config.audio.toggle_shortcut = toggle_shortcut;
            config.audio.push_to_talk_key = push_to_talk_key;
            config.audio.max_duration = max_duration;
            config.audio.min_duration = min_duration;
            config.audio.revise_enabled = revise_enabled;
            config.audio.revise_provider = revise_provider;
            config.audio.revise_prompt_global = revise_prompt_global;
            config.audio.preferred_languages = preferred_languages;
            config.audio.ptt_activation_delay_ms = ptt_activation_delay_ms;
            config.save()
        });
        if let Err(e) = saved {
            eprintln!(
                "[migrate] failed to save migrated audio settings to config.toml: {}",
                e
            );
        } else {
            eprintln!("[migrate] audio settings migrated to config.toml successfully");
        }
    }

    // Drop the table to prevent running it again
    let _ = conn.execute("DROP TABLE IF EXISTS audio_config", []);
}
