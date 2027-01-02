//! Web API module for Grove

pub mod auth;
pub mod csrf;
pub mod device_auth;
pub mod error;
pub(crate) mod frontend_files;
pub mod handlers;
pub(crate) mod mobile_banner;
#[cfg(feature = "perf-monitor")]
pub mod perf_middleware;
#[cfg(feature = "perf-monitor")]
pub mod perf_tracing;
pub mod radio_server;
#[cfg(feature = "gui")]
pub mod startup_gate;
pub mod state;
pub mod tls;

pub use state::{init_file_watchers, shutdown_file_watchers};

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, Response, StatusCode, Uri},
    middleware::{self, Next},
    response::IntoResponse,
    routing::{any, delete, get, patch, post, put},
    Router,
};
use std::path::PathBuf;
use std::sync::Arc;
use tower_http::{
    cors::{Any, CorsLayer},
    services::{ServeDir, ServeFile},
};

use auth::ServerAuth;

#[allow(clippy::disallowed_methods)] // In rust-embed's generated debug reader.
mod embedded {
    /// Embedded frontend assets (built from grove-web/dist). A release leaves
    /// out the source maps, which weigh more than everything else together;
    /// they are attached to the GitHub Release instead.
    #[derive(rust_embed::Embed)]
    #[folder = "grove-web/dist"]
    #[cfg_attr(not(debug_assertions), exclude = "*.map")]
    pub(crate) struct FrontendAssets;
}
pub(crate) use embedded::FrontendAssets;

async fn api_not_found() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "application/json")],
        r#"{"message":"API route not found"}"#,
    )
}

/// Create the API router
pub fn create_api_router() -> Router {
    let v1 = Router::new()
        // Version API
        .route("/version", get(handlers::version::get_version))
        // Paired machines
        .route(
            "/machines",
            get(handlers::machines::overview).post(handlers::machines::pair),
        )
        .route("/machines/self", get(handlers::machines::this))
        .route("/machines/link", get(handlers::machines::link))
        .route("/machines/notifications", get(handlers::hooks::inbox))
        .route(
            "/machines/notifications/remove",
            post(handlers::hooks::remove_from_inbox),
        )
        .route(
            "/machines/{id}",
            patch(handlers::machines::update).delete(handlers::machines::remove),
        )
        .route("/machines/{id}/open", post(handlers::machines::open))
        .route("/machines/{id}/via/{*rest}", any(handlers::machines::via))
        .route(
            "/machines/{id}/session",
            post(handlers::machines::refresh_session),
        )
        // Agent usage quota API (Claude Code / Codex / Gemini)
        .route(
            "/agent-usage/{agent}",
            get(handlers::agent_usage::get_agent_usage),
        )
        // How plugins want an Agent's model list shown (model middleware)
        .route(
            "/agent-models/annotate",
            post(handlers::agent_models::annotate),
        )
        // Update check API
        .route(
            "/share-profile",
            get(handlers::shares::get_profile).put(handlers::shares::put_profile),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/shares",
            get(handlers::shares::list_links).post(handlers::shares::create_link),
        )
        .route("/shares/{token}", delete(handlers::shares::delete_link))
        .route(
            "/shares/{token}/scope",
            put(handlers::shares::set_link_scope),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/share-items",
            get(handlers::shares::share_items),
        )
        .route("/shares/{token}/stop", post(handlers::shares::revoke_link))
        .route(
            "/shares/{token}/visitors/{visitorId}",
            delete(handlers::shares::remove_visitor),
        )
        .route(
            "/shared",
            get(handlers::shares::list_received).post(handlers::shares::add_link),
        )
        .route("/shared/preview", post(handlers::shares::preview_link))
        .route("/shared/{id}", delete(handlers::shares::remove_received))
        .route("/shared/{id}/seen", post(handlers::shares::mark_seen))
        .route("/shared/{id}/host/{*rest}", any(handlers::shares::via_host))
        .route("/update-check", get(handlers::update::check_update))
        // In-app update API (AppBundle mode)
        .route(
            "/app-update/start",
            post(handlers::update::start_app_update),
        )
        .route(
            "/app-update/progress",
            get(handlers::update::get_app_update_progress),
        )
        .route(
            "/app-update/install",
            post(handlers::update::install_app_update),
        )
        // Config API
        // Grove MCP: Settings and the authorize page
        .route(
            "/grove-mcp",
            get(handlers::grove_mcp_auth::settings)
                .patch(handlers::grove_mcp_auth::update_settings),
        )
        .route(
            "/grove-mcp/connections/{id}",
            delete(handlers::grove_mcp_auth::revoke),
        )
        .route(
            "/grove-mcp/oauth/client",
            get(handlers::grove_mcp_auth::authorize_info),
        )
        .route(
            "/grove-mcp/oauth/decide",
            post(handlers::grove_mcp_auth::decide),
        )
        .route("/config", get(handlers::config::get_config))
        .route("/config", patch(handlers::config::patch_config))
        // IM Connect adapters and their Grove Session targets.
        .route(
            "/connects",
            get(handlers::connects::list).post(handlers::connects::create),
        )
        .route("/connect-platforms", get(handlers::connects::platforms))
        .route(
            "/connects/{id}",
            put(handlers::connects::update).delete(handlers::connects::delete),
        )
        .route("/connects/{id}/verify", post(handlers::connects::verify))
        .route(
            "/connects/credentials/verify",
            post(handlers::connects::verify_credentials),
        )
        .route(
            "/connects/registration",
            post(handlers::connects::begin_registration),
        )
        .route(
            "/connects/registration/{id}",
            get(handlers::connects::registration_status)
                .post(handlers::connects::submit_registration)
                .delete(handlers::connects::cancel_registration),
        )
        .route(
            "/connects/registration/finish",
            post(handlers::connects::finish_registration),
        )
        .route(
            "/config/applications",
            get(handlers::config::list_applications),
        )
        .route(
            "/config/applications/icon",
            get(handlers::config::get_app_icon),
        )
        .route(
            "/buddies",
            get(handlers::buddies::list).post(handlers::buddies::create),
        )
        .route("/buddies/order", patch(handlers::buddies::order))
        .route("/buddies/reachable", get(handlers::buddies::reachable))
        .route(
            "/buddies/{id}",
            get(handlers::buddies::get)
                .patch(handlers::buddies::update)
                .delete(handlers::buddies::archive),
        )
        .route("/buddies/{id}/agent", post(handlers::buddies::switch_agent))
        .route("/buddies/{id}/pin", put(handlers::buddies::pin))
        .route(
            "/buddies/{id}/delegations",
            get(handlers::buddies::delegations),
        )
        .route(
            "/buddies/{id}/delegations/{did}/cancel",
            post(handlers::buddies::cancel),
        )
        .route(
            "/buddy-groups",
            get(handlers::buddy_groups::list).post(handlers::buddy_groups::create),
        )
        .route(
            "/buddy-groups/{id}",
            get(handlers::buddy_groups::get)
                .patch(handlers::buddy_groups::update)
                .delete(handlers::buddy_groups::disband),
        )
        .route("/buddy-groups/{id}/pin", put(handlers::buddy_groups::pin))
        .route(
            "/buddy-groups/{id}/stop",
            post(handlers::buddy_groups::stop),
        )
        .route(
            "/buddy-groups/{id}/messages",
            get(handlers::buddy_groups::messages)
                .post(handlers::buddy_groups::send)
                .layer(DefaultBodyLimit::max(128 * 1024 * 1024)),
        )
        .route(
            "/buddy-groups/{id}/members",
            post(handlers::buddy_groups::add_member),
        )
        .route(
            "/buddy-groups/{id}/members/{buddy_id}",
            delete(handlers::buddy_groups::remove_member),
        )
        .route(
            "/buddy-groups/{id}/members/{buddy_id}/ask",
            post(handlers::buddy_groups::ask_again),
        )
        // Custom Agent (Persona) API
        .route(
            "/custom-agents",
            get(handlers::custom_agent::list).post(handlers::custom_agent::create),
        )
        .route(
            "/custom-agents/{id}",
            patch(handlers::custom_agent::update).delete(handlers::custom_agent::delete),
        )
        // User keymap (Command System)
        .route(
            "/keymap",
            get(handlers::keymap::list).delete(handlers::keymap::reset_all),
        )
        .route("/keymap/override", put(handlers::keymap::set_override))
        .route("/keymap/overrides", put(handlers::keymap::set_overrides))
        .route(
            "/keymap/override/{id}",
            delete(handlers::keymap::remove_override),
        )
        .route("/keymap/disabled", put(handlers::keymap::set_disabled))
        // On-demand resource monitoring, available in production builds.
        .route(
            "/resources/processes",
            get(handlers::resource_monitor::processes::snapshot),
        )
        .route(
            "/resources/storage",
            get(handlers::resource_monitor::storage::status),
        )
        .route(
            "/resources/storage/refresh",
            post(handlers::resource_monitor::storage::refresh),
        )
        .route(
            "/resources/storage/children",
            get(handlers::resource_monitor::storage::children),
        )
        // Environment API
        .route("/env/check", get(handlers::env::check_all))
        .route("/env/check/{name}", get(handlers::env::check_one))
        .route("/env/check-commands", post(handlers::env::check_commands))
        // First-run setup: the tools Grove needs here
        .route("/setup/tools", get(handlers::setup::tools))
        .route("/setup/tools/{id}/install", post(handlers::setup::install))
        // Global Excalidraw library API (shared across all tasks/sketches).
        // The editor sync path (SketchCanvas `onLibraryChange`) PUTs the
        // full library every time, and a real user library can be many MB
        // (e.g. Google icons alone is ~6MB), so we raise the body limit to
        // 128MB instead of disabling it outright — auth-gated LAN exposure
        // (`grove mobile`) makes "unbounded" PUTs an OOM vector. The
        // `libraries::upsert` path enforces per-item, total-item, and
        // total-byte caps as a second layer of defense.
        .route(
            "/library",
            get(handlers::libraries::get_library)
                .put(handlers::libraries::put_library)
                .delete(handlers::libraries::delete_library)
                .layer(DefaultBodyLimit::max(128 * 1024 * 1024)),
        );

    // Process-level perf metrics (RSS + CPU%) and per-handler timing
    // stats for the perf-build frontend. Only registered when the
    // `perf-monitor` cargo feature is on.
    #[cfg(feature = "perf-monitor")]
    let v1 = v1
        .route("/perf/sysinfo", get(handlers::perf::sysinfo_handler))
        .route(
            "/perf/handler-stats",
            get(handlers::perf::handler_stats_handler),
        )
        .route(
            "/perf/handler-stats/reset",
            post(handlers::perf::handler_stats_reset),
        )
        .route("/perf/traces", get(handlers::perf::list_traces_handler))
        .route(
            "/perf/traces/{trace_id}",
            get(handlers::perf::get_trace_handler),
        );

    let v1 = v1
        // Diagram rendering API
        .route("/render/d2", post(handlers::render::render_d2))
        // URL metadata (used by Add Link dialog)
        .route(
            "/url/metadata",
            post(handlers::url_metadata::fetch_url_metadata),
        )
        // Browser Extension WebSocket integration
        .route("/extension/ws", get(handlers::extension::ws_handler))
        // Browser Extension Query Tabs integration
        .route(
            "/extension/tabs",
            get(handlers::extension::get_extension_tabs),
        )
        // Lightweight connection probe — pure check of EXTENSION_SESSION,
        // doesn't hit the WS bridge. Settings page / install dialog use this
        // for the status badge instead of polling /tabs.
        .route(
            "/extension/status",
            get(handlers::extension::get_extension_status),
        )
        // Browser panel: live view, handing control to the user, and the
        // decision to let a Task reach the personal browser.
        .route("/browser/{project}/{task}", get(handlers::browser::status))
        .route(
            "/browser/{project}/{task}/stream",
            get(handlers::browser::stream),
        )
        .route(
            "/browser/{project}/{task}/tab",
            post(handlers::browser::tab),
        )
        // Apps the user's Agents built
        .route("/apps", get(handlers::apps::list))
        .route("/apps/events", get(handlers::apps::events))
        .route(
            "/apps/{id}",
            get(handlers::apps::get).delete(handlers::apps::delete),
        )
        .route("/apps/{id}/release", post(handlers::apps::release))
        .route(
            "/apps/{id}/release/request",
            delete(handlers::apps::decline_release),
        )
        .route("/apps/{id}/stop", post(handlers::apps::stop_sharing))
        .route("/apps/{id}/code", get(handlers::apps::code))
        .route(
            "/apps/{id}/links",
            get(handlers::apps::links).post(handlers::apps::create_link),
        )
        .route(
            "/apps/{id}/links/{token}",
            delete(handlers::apps::delete_link),
        )
        .route(
            "/apps/{id}/links/{token}/stop",
            post(handlers::apps::stop_link),
        )
        .route(
            "/apps/{id}/visitors/{visitor}",
            put(handlers::apps::set_visitor_role).delete(handlers::apps::remove_visitor),
        )
        .route("/apps/{id}/access", post(handlers::apps::decide_access))
        .route(
            "/apps/{id}/call",
            post(handlers::apps::call).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        // A chat Session asking to use the user's browser or computer.
        .route(
            "/approvals/{project}/{task}",
            get(handlers::approvals::pending).post(handlers::approvals::decide),
        )
        // The latest screenshot an agent took of the user's computer.
        .route(
            "/computer/{project}/{task}",
            get(handlers::computer::status),
        )
        .route(
            "/computer/{project}/{task}/screenshot",
            get(handlers::computer::screenshot),
        )
        .route(
            "/computer/{project}/{task}/close",
            post(handlers::computer::close),
        )
        // What macOS lets Computer Use do, for Settings.
        .route(
            "/computer-permissions",
            get(handlers::computer::permissions),
        )
        .route(
            "/computer-permissions/request",
            post(handlers::computer::request_permission),
        )
        // Companion package download (zip of grove-extension/dist)
        .route(
            "/extension/download",
            get(handlers::extension::download_extension),
        )
        // Install companion to user-chosen directory for Chrome Load Unpacked
        .route(
            "/extension/install",
            post(handlers::extension::install_extension_to_disk),
        )
        // Native folder picker for choosing the install location
        .route(
            "/extension/browse-install-folder",
            get(handlers::extension::browse_install_folder),
        )
        // Reveal the install directory in OS file manager
        .route(
            "/extension/reveal-path",
            post(handlers::extension::reveal_install_path),
        )
        // Best-effort launch of chrome://extensions/ for the install wizard
        .route(
            "/extension/open-chrome",
            post(handlers::extension::open_chrome_extensions),
        )
        // Plugin development API (scaffold a starter into a chosen folder)
        .route(
            "/plugins/browse-folder",
            get(handlers::plugins::browse_plugin_folder),
        )
        .route(
            "/plugins/scaffold",
            post(handlers::plugins::scaffold_plugin),
        )
        .route(
            "/plugins/install-local",
            post(handlers::plugins::install_local),
        )
        .route("/plugins/install-git", post(handlers::plugins::install_git))
        .route(
            "/plugins/install-zip",
            post(handlers::plugins::install_zip).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route(
            "/plugins",
            get(handlers::plugins::list_plugins).post(handlers::plugins::register_plugin),
        )
        .route("/plugins/{id}", delete(handlers::plugins::delete_plugin))
        .route(
            "/plugins/{id}/approve",
            post(handlers::plugins::approve_plugin),
        )
        .route(
            "/plugins/{id}/revoke",
            post(handlers::plugins::revoke_plugin),
        )
        .route(
            "/plugins/{id}/reveal",
            post(handlers::plugins::reveal_plugin_folder),
        )
        .route(
            "/plugins/{id}/data-dir",
            get(handlers::plugins::list_plugin_data),
        )
        .route(
            "/plugins/{id}/data/{*path}",
            get(handlers::plugins::read_plugin_data)
                .put(handlers::plugins::write_plugin_data)
                .delete(handlers::plugins::delete_plugin_data),
        )
        .route(
            "/plugins/{id}/data-bytes/{*path}",
            get(handlers::plugins::read_plugin_bytes).put(handlers::plugins::write_plugin_bytes),
        )
        .route(
            "/plugins/{id}/asset/{*path}",
            get(handlers::plugins::serve_plugin_asset),
        )
        .route(
            "/plugins/{id}/project-file",
            get(handlers::plugins::read_project_file),
        )
        .route(
            "/plugins/{id}/project-dir",
            get(handlers::plugins::list_project_dir),
        )
        .route(
            "/plugins/{id}/backend/invoke",
            post(handlers::plugins::backend_invoke),
        )
        .route("/plugins/{id}/exec", post(handlers::plugins::exec_command))
        .route("/plugins/{id}/host", post(handlers::plugins::host_call))
        .route("/view", post(handlers::plugins::report_view))
        .route("/view/{surface}", delete(handlers::plugins::remove_view))
        .route(
            "/plugins/{id}/update",
            delete(handlers::plugins::discard_plugin_update),
        )
        .route(
            "/plugins/{id}/update/apply",
            post(handlers::plugins::apply_plugin_update),
        )
        .route(
            "/plugins/{id}/runtime",
            get(handlers::plugins::plugin_runtime),
        )
        .route(
            "/plugins/{id}/runtime/{action}",
            post(handlers::plugins::control_plugin_runtime),
        )
        .route("/plugins/{id}/events", post(handlers::plugins::emit_event))
        .route(
            "/plugins/{id}/events/subscribe",
            get(handlers::plugins::subscribe_events),
        )
        .route(
            "/plugins/{id}/update-sdk",
            post(handlers::plugins::update_plugin_sdk),
        )
        .route("/plugins/{id}/chat/list", get(handlers::plugins::chat_list))
        .route(
            "/plugins/{id}/chat/send",
            post(handlers::plugins::chat_send),
        )
        // Folder selection API
        .route("/browse-folder", get(handlers::folder::browse_folder))
        .route("/folders/roots", get(handlers::folder::folder_roots))
        .route("/folders/list", get(handlers::folder::list_folder))
        // Read file API (for Plan File rendering)
        .route("/read-file", get(handlers::folder::read_file))
        // Terminal WebSocket
        .route("/terminal", get(handlers::terminal::ws_handler))
        // Task Terminal WebSocket (tmux session)
        .route(
            "/projects/{id}/tasks/{taskId}/terminal",
            get(handlers::terminal::task_terminal_handler),
        )
        .route("/sessions", get(handlers::sessions::list_all))
        // Chat CRUD
        .route(
            "/projects/{id}/tasks/{taskId}/chats",
            get(handlers::acp::list_chats).post(handlers::acp::create_chat),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}",
            patch(handlers::acp::update_chat).delete(handlers::acp::delete_chat),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/archived",
            get(handlers::acp::list_archived_chats),
        )
        // Dashboard "Needs you": answer a simple pending elicitation inline.
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/pending-form",
            get(handlers::tasks::pending_form::get_pending_form)
                .post(handlers::tasks::pending_form::answer_pending_form),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/archive",
            post(handlers::acp::archive_chat),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/restore",
            post(handlers::acp::restore_chat),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/pin",
            put(handlers::acp::set_chat_pinned),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/attachments",
            post(handlers::acp::upload_chat_attachment).layer(DefaultBodyLimit::max(
                handlers::acp::CHAT_ATTACHMENT_BODY_LIMIT,
            )),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/import-sessions",
            get(handlers::acp::list_import_sessions).post(handlers::acp::import_session),
        )
        // Chat WebSocket (per-chat)
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/ws",
            get(handlers::acp::chat_ws_handler),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/auth-terminal/{methodId}",
            get(handlers::auth_terminal::ws_handler),
        )
        // Agent marketplace — unified view of ACP registry + supplement + probe.
        .route(
            "/agents/marketplace",
            get(handlers::marketplace::list_marketplace),
        )
        .route(
            "/agents/installed",
            get(handlers::marketplace::list_installed_agents),
        )
        .route(
            "/agents/marketplace/refresh",
            post(handlers::marketplace::refresh_registry),
        )
        .route(
            "/agents/marketplace/{id}/install",
            post(handlers::marketplace::install_agent)
                .delete(handlers::marketplace::uninstall_agent),
        )
        .route(
            "/agents/marketplace/{id}",
            patch(handlers::marketplace::patch_agent),
        )
        // Chat History (read-only observation mode)
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/history",
            frontend_files::compressed(get(handlers::acp::get_chat_history)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/subagent-history",
            frontend_files::compressed(get(handlers::acp::get_subagent_history)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/images/{name}",
            get(handlers::acp::get_chat_image),
        )
        // Take Control (kill remote session owner)
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/take-control",
            post(handlers::acp::take_control),
        )
        // Restart the ACP process / remote WebSocket while preserving the
        // Grove chat and its persisted ACP session id.
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/reconnect",
            post(handlers::acp::reconnect_chat),
        )
        // Fork chat (ACP session/fork)
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/fork",
            post(handlers::acp::fork_chat),
        )
        // Rewind chat (ACP session/rewind)
        .route(
            "/projects/{id}/tasks/{taskId}/chats/{chatId}/rewind",
            post(handlers::acp::rewind_chat),
        )
        // Projects API
        .route("/projects", get(handlers::projects::list_projects))
        .route("/projects", post(handlers::projects::add_project))
        .route("/projects/order", put(handlers::projects::reorder_projects))
        .route(
            "/projects/new",
            post(handlers::projects::create_new_project),
        )
        .route("/projects/clone", post(handlers::projects::clone_project))
        .route("/projects/{id}", get(handlers::projects::get_project))
        .route("/projects/{id}", patch(handlers::projects::rename_project))
        .route("/projects/{id}", delete(handlers::projects::delete_project))
        .route(
            "/projects/{id}/archive",
            post(handlers::projects::archive_project),
        )
        .route(
            "/projects/{id}/restore",
            post(handlers::projects::restore_project),
        )
        .route("/projects/{id}/stats", get(handlers::projects::get_stats))
        // Unified read-only file API. Project, Resource and Task routes share
        // the same resolver, access policy and streaming response builder.
        .route(
            "/projects/{id}/files/raw",
            get(handlers::files::project_file),
        )
        .route(
            "/projects/{id}/resource/files/raw",
            get(handlers::files::resource_file),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/files/raw",
            get(handlers::files::task_file),
        )
        // Any file on the host, for file links in chat. Owner only: share
        // links have their own routes and never reach these.
        .route("/host-files/resolve", get(handlers::host_files::resolve))
        .route("/host-files/raw", get(handlers::host_files::raw))
        .route("/host-files/open", post(handlers::host_files::open))
        // Studio Resource API
        .route(
            "/projects/{id}/resource",
            get(handlers::projects::list_resources).delete(handlers::projects::delete_resource),
        )
        .route(
            "/projects/{id}/resource/upload",
            post(handlers::projects::upload_resource).layer(DefaultBodyLimit::max(
                handlers::studio_common::MAX_UPLOAD_SIZE,
            )),
        )
        .route(
            "/projects/{id}/resource/workdir",
            get(handlers::projects::list_resource_workdirs)
                .post(handlers::projects::add_resource_workdir)
                .delete(handlers::projects::delete_resource_workdir),
        )
        .route(
            "/projects/{id}/resource/workdir/open",
            post(handlers::projects::open_resource_workdir),
        )
        .route(
            "/projects/{id}/resource/preview",
            get(handlers::projects::preview_resource),
        )
        .route(
            "/projects/{id}/resource/download",
            get(handlers::projects::download_resource),
        )
        .route(
            "/projects/{id}/resource/open",
            post(handlers::projects::open_resource),
        )
        .route(
            "/projects/{id}/resource/folder",
            post(handlers::projects::create_resource_folder),
        )
        .route(
            "/projects/{id}/resource/move",
            post(handlers::projects::move_resource),
        )
        .route(
            "/projects/{id}/resource/link",
            post(handlers::projects::create_resource_link)
                .patch(handlers::projects::update_resource_link),
        )
        .route(
            "/projects/{id}/linked-projects",
            get(handlers::projects::get_project_linked_projects)
                .put(handlers::projects::update_project_linked_projects),
        )
        .route(
            "/projects/{id}/agent-context",
            get(handlers::projects::get_agent_context),
        )
        .route(
            "/projects/{id}/instructions",
            get(handlers::projects::get_instructions).put(handlers::projects::update_instructions),
        )
        .route("/projects/{id}/memory", get(handlers::projects::get_memory))
        .route(
            "/projects/{id}/memory/migrate",
            post(handlers::projects::migrate_memory),
        )
        .route(
            "/statistics/global",
            get(handlers::statistics::get_global_statistics),
        )
        .route(
            "/statistics/project/{id}",
            get(handlers::statistics::get_project_statistics),
        )
        .route(
            "/statistics/project/{id}/task/{taskId}",
            get(handlers::statistics::get_task_statistics),
        )
        .route(
            "/projects/{id}/branches",
            get(handlers::projects::get_branches),
        )
        // Open IDE/Terminal API
        .route(
            "/projects/{id}/open-ide",
            post(handlers::projects::open_ide),
        )
        .route(
            "/projects/{id}/open-terminal",
            post(handlers::projects::open_terminal),
        )
        .route(
            "/projects/{id}/init-git",
            post(handlers::projects::init_git),
        )
        // Tasks API
        .route(
            "/projects/{id}/tasks",
            get(handlers::tasks::list_tasks).post(handlers::tasks::create_task),
        )
        .route(
            "/projects/{id}/tasks/order",
            put(handlers::tasks::reorder_tasks),
        )
        .route(
            "/projects/{id}/tasks/{taskId}",
            get(handlers::tasks::get_task).patch(handlers::tasks::rename_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}",
            delete(handlers::tasks::delete_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/activate",
            post(handlers::tasks::activate_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/linked-projects",
            get(handlers::tasks::get_linked_projects).put(handlers::tasks::update_linked_projects),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/symbols/lookup",
            get(handlers::symbols::lookup_symbol),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/symbols/reindex",
            post(handlers::symbols::reindex_symbols),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/archive",
            post(handlers::tasks::archive_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/recover",
            post(handlers::tasks::recover_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph",
            get(handlers::tasks::get_task_graph),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/spawn",
            post(handlers::tasks::graph_spawn),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/edges",
            post(handlers::tasks::graph_add_edge),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/edges/{edge_id}",
            patch(handlers::tasks::graph_update_edge).delete(handlers::tasks::graph_delete_edge),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/edges/{edge_id}/remind",
            post(handlers::tasks::graph_remind),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/chats/{chat_id}/duty",
            patch(handlers::tasks::graph_update_duty),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/chats/{chat_id}/message",
            post(handlers::tasks::graph_send_message),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/graph/chats/{chat_id}/mention-candidates",
            get(handlers::tasks::mention_candidates),
        )
        // Notes API
        .route(
            "/projects/{id}/tasks/{taskId}/notes",
            get(handlers::tasks::get_notes).put(handlers::tasks::update_notes),
        )
        // Sketches API
        .route(
            "/projects/{id}/tasks/{taskId}/sketches",
            get(handlers::tasks::list_sketches).post(handlers::tasks::create_sketch),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/{sketchId}",
            get(handlers::tasks::get_scene)
                .put(handlers::tasks::put_scene)
                .patch(handlers::tasks::patch_scene)
                .delete(handlers::tasks::delete_sketch)
                // Dense sketches (hundreds of elements, image fills via
                // `files`) can exceed Axum's default 2 MB body cap; raise
                // it for this route. `DefaultBodyLimit` is only evaluated
                // when a handler extracts the request body, so GET/DELETE
                // (no body extractor) are unaffected — the limit is in
                // effect a PUT/PATCH-only policy even though the layer sits
                // on the full MethodRouter.
                .layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/{sketchId}/rename",
            post(handlers::tasks::rename_sketch),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/{sketchId}/thumbnail",
            post(handlers::tasks::upload_sketch_thumbnail)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
                .get(handlers::tasks::get_sketch_thumbnail),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/{sketchId}/history",
            get(handlers::tasks::list_sketch_history),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/{sketchId}/restore",
            post(handlers::tasks::restore_sketch_checkpoint),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/comments",
            get(handlers::tasks::list_sketch_comments).post(handlers::tasks::create_sketch_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/sketches/ws",
            get(handlers::tasks::sketch_ws::ws_handler),
        )
        // Designs API (Studio): HTML pages on a board
        .route(
            "/projects/{id}/tasks/{taskId}/designs",
            get(handlers::tasks::list_designs),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/guide",
            get(handlers::tasks::get_design_guide),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/comments",
            get(handlers::tasks::list_design_comments).post(handlers::tasks::create_design_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/import",
            // A zip of up to 100 MB.
            post(handlers::tasks::import_design).layer(DefaultBodyLimit::max(101 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/export",
            get(handlers::tasks::export_design),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/pages/{file}/export",
            get(handlers::tasks::export_design_page),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/layout",
            patch(handlers::tasks::update_design_layout),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/styles",
            put(handlers::tasks::update_design_style).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/marks",
            put(handlers::tasks::update_design_marks).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/pages",
            post(handlers::tasks::create_design_page)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/pages/{file}/remove",
            post(handlers::tasks::remove_design_page)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/pages/{file}",
            get(handlers::tasks::get_design_page)
                .put(handlers::tasks::update_design_page)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/designs/{design}/pages/{file}/capture",
            // A full-page PNG, base64 in JSON.
            post(handlers::tasks::upload_design_capture)
                .layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        // Git operations API
        .route(
            "/projects/{id}/tasks/{taskId}/sync",
            post(handlers::tasks::sync_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/commit",
            post(handlers::tasks::commit_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/merge",
            post(handlers::tasks::merge_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/reset",
            post(handlers::tasks::reset_task),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/rebase-to",
            post(handlers::tasks::rebase_to_task),
        )
        // Task Files API
        .route(
            "/projects/{id}/tasks/{taskId}/files",
            get(handlers::tasks::list_files),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/file",
            get(handlers::tasks::get_file).put(handlers::tasks::update_file),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/file/raw",
            get(handlers::tasks::get_file_raw),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/dir-entries",
            get(handlers::tasks::dir_entries),
        )
        // Studio Artifacts API
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts",
            get(handlers::tasks::list_artifacts).delete(handlers::tasks::delete_artifact),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/preview",
            get(handlers::tasks::preview_artifact),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/download",
            get(handlers::tasks::download_artifact),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/zip",
            get(handlers::tasks::download_artifacts_zip),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/upload",
            post(handlers::tasks::upload_artifact).layer(DefaultBodyLimit::max(
                handlers::studio_common::MAX_UPLOAD_SIZE,
            )),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/workdir",
            get(handlers::tasks::list_artifact_workdirs)
                .post(handlers::tasks::add_artifact_workdir)
                .delete(handlers::tasks::delete_artifact_workdir),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/workdir/open",
            post(handlers::tasks::open_artifact_workdir),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/open",
            post(handlers::tasks::open_artifact),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/sync-to-resource",
            post(handlers::tasks::sync_artifact_to_resource),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/artifacts/link",
            post(handlers::tasks::create_artifact_link)
                .patch(handlers::tasks::update_artifact_link),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/open-folder",
            post(handlers::tasks::open_folder),
        )
        // File System Operations API
        .route(
            "/projects/{id}/tasks/{taskId}/fs/create-file",
            post(handlers::tasks::create_file),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/fs/create-dir",
            post(handlers::tasks::create_directory),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/fs/delete",
            delete(handlers::tasks::delete_path),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/fs/copy",
            post(handlers::tasks::copy_file),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/fs/move",
            post(handlers::tasks::move_file),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/fs/open",
            post(handlers::tasks::open_file),
        )
        // Diff/Changes API
        .route(
            "/projects/{id}/tasks/{taskId}/diff",
            get(handlers::tasks::get_diff),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/diff/file",
            get(handlers::tasks::get_single_file_diff),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/commits",
            get(handlers::tasks::get_commits),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/git/status",
            get(handlers::tasks::get_task_git_status),
        )
        // Review Comments API
        .route(
            "/projects/{id}/tasks/{taskId}/review",
            get(handlers::tasks::get_review_comments).post(handlers::tasks::reply_review_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/comments",
            post(handlers::tasks::create_review_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/comments/{commentId}",
            delete(handlers::tasks::delete_review_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/comments/{commentId}/status",
            put(handlers::tasks::update_review_comment_status),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/comments/{commentId}/content",
            put(handlers::tasks::edit_review_comment),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/comments/{commentId}/replies/{replyId}",
            put(handlers::tasks::edit_review_reply).delete(handlers::tasks::delete_review_reply),
        )
        .route(
            "/projects/{id}/tasks/{taskId}/review/bulk-delete",
            post(handlers::tasks::bulk_delete_review_comments),
        )
        // Hooks API
        .route(
            "/hooks",
            get(handlers::hooks::list_all_hooks).delete(handlers::hooks::clear_all_hooks),
        )
        .route("/hooks/remove", post(handlers::hooks::remove_hooks))
        .route("/hooks/preview", post(handlers::hooks::preview_sound))
        .route("/hooks/test", post(handlers::hooks::send_test_notification))
        .route(
            "/projects/{id}/hooks/{taskId}",
            delete(handlers::hooks::dismiss_hook),
        )
        // Desktop banner action endpoints (OS notification click-through:
        // open task / approve / deny). Deliberately INSIDE the authenticated
        // router: a remote GUI reaches them through its signing proxy, and a
        // LAN attacker cannot forge a permission response. The `grove hooks`
        // report endpoint is the only intentionally unauthenticated intake.
        .route(
            "/gui/open-task",
            post(handlers::hooks::handle_gui_open_task),
        )
        .route(
            "/gui/resolve-permission",
            post(handlers::hooks::handle_gui_resolve_permission),
        )
        // Project Git API
        .route("/projects/{id}/git/status", get(handlers::git::get_status))
        .route(
            "/projects/{id}/git/branches",
            get(handlers::git::get_branches).post(handlers::git::create_branch),
        )
        .route(
            "/projects/{id}/git/branches/{name}",
            delete(handlers::git::delete_branch),
        )
        .route(
            "/projects/{id}/git/branches/{name}/rename",
            post(handlers::git::rename_branch),
        )
        .route(
            "/projects/{id}/git/commits",
            get(handlers::git::get_commits),
        )
        .route(
            "/projects/{id}/git/remotes",
            get(handlers::git::get_remotes),
        )
        .route("/projects/{id}/git/checkout", post(handlers::git::checkout))
        .route("/projects/{id}/git/pull", post(handlers::git::pull))
        .route("/projects/{id}/git/push", post(handlers::git::push))
        .route("/projects/{id}/git/fetch", post(handlers::git::fetch))
        .route("/projects/{id}/git/stash", post(handlers::git::stash))
        .route("/projects/{id}/git/commit", post(handlers::git::commit))
        // AI Settings API — Providers
        .route(
            "/ai/providers",
            get(handlers::ai::list_providers).post(handlers::ai::create_provider),
        )
        .route("/ai/models", get(handlers::ai::list_models))
        .route("/ai/models/test", post(handlers::ai::test_provider_model))
        .route(
            "/ai/providers/{id}",
            put(handlers::ai::update_provider).delete(handlers::ai::delete_provider),
        )
        .route(
            "/ai/providers/{id}/verify",
            post(handlers::ai::verify_provider),
        )
        .route(
            "/call/settings",
            get(handlers::call::get_settings).put(handlers::call::save_settings),
        )
        .route("/call/models", get(handlers::call::models))
        .route("/call/llms", get(handlers::call::llms))
        .route("/call/voices", get(handlers::call::voices))
        .route(
            "/call/agents",
            get(handlers::call::agents).post(handlers::call::create_agent),
        )
        .route(
            "/call/agent",
            get(handlers::call::get_agent).put(handlers::call::sync_agent),
        )
        .route("/call/start", post(handlers::call::start))
        .route("/call/log", post(handlers::call::save_log))
        .route(
            "/call/conversations/{id}",
            get(handlers::call::conversation),
        )
        .route(
            "/call/conversations/{id}/audio",
            get(handlers::call::conversation_audio),
        )
        .route(
            "/ai/speaking-profiles",
            get(handlers::ai::list_speaking_profiles).post(handlers::ai::create_speaking_profile),
        )
        .route(
            "/ai/speaking-profiles/{id}",
            put(handlers::ai::update_speaking_profile)
                .delete(handlers::ai::delete_speaking_profile),
        )
        .route(
            "/ai/speaking-profiles/{id}/preview",
            post(handlers::ai::preview_speaking_profile),
        )
        .route(
            "/ai/speaking-providers/{provider_id}/voices",
            get(handlers::ai::list_speaking_voices),
        )
        .route(
            "/ai/speaking-providers/{provider_id}/schema",
            get(handlers::ai::get_speaking_provider_schema),
        )
        .route(
            "/ai/agent-voice/runtime/ws",
            get(handlers::ai::agent_voice_runtime_ws),
        )
        // AI Settings API — Audio
        .route("/ai/transcribe", post(handlers::ai::transcribe))
        .route("/ai/revise", post(handlers::ai::revise_transcript))
        .route(
            "/ai/transcripts",
            get(handlers::transcripts::list).post(handlers::transcripts::add),
        )
        .route("/ai/transcripts/stats", get(handlers::transcripts::stats))
        .route(
            "/ai/transcripts/{id}",
            axum::routing::delete(handlers::transcripts::delete),
        )
        .route(
            "/ai/transcribe-stream",
            get(handlers::ai_stream::transcribe_stream_ws_handler),
        )
        .route(
            "/ai/audio",
            get(handlers::ai::get_audio).put(handlers::ai::save_audio_global),
        )
        .route(
            "/projects/{id}/ai/audio",
            put(handlers::ai::save_audio_project),
        )
        // Skills API — Agents
        .route(
            "/skills/agents",
            get(handlers::skills::list_agents).post(handlers::skills::add_agent),
        )
        .route(
            "/skills/agents/{id}",
            put(handlers::skills::update_agent).delete(handlers::skills::delete_agent),
        )
        .route(
            "/skills/agents/{id}/toggle",
            post(handlers::skills::toggle_agent),
        )
        // Skills API — Sources
        .route(
            "/skills/sources",
            get(handlers::skills::list_sources).post(handlers::skills::add_source),
        )
        .route(
            "/skills/sources/sync-all",
            post(handlers::skills::sync_all_sources),
        )
        .route(
            "/skills/sources/auto-sync",
            post(handlers::skills::auto_sync_sources),
        )
        .route(
            "/skills/sources/check-updates",
            post(handlers::skills::check_updates),
        )
        .route(
            "/skills/sources/{name}",
            put(handlers::skills::update_source).delete(handlers::skills::delete_source),
        )
        .route(
            "/skills/sources/{name}/sync",
            post(handlers::skills::sync_source),
        )
        .route(
            "/skills/sources/{name}/rename",
            post(handlers::skills::rename_source),
        )
        // Skills API — Explore & Install
        .route("/skills/explore", get(handlers::skills::explore_skills))
        .route(
            "/skills/explore/{source}/{skill}",
            get(handlers::skills::get_skill_detail),
        )
        .route("/skills/installed", get(handlers::skills::list_installed))
        .route("/skills/install", post(handlers::skills::install_skill))
        .route(
            "/skills/installed/{repo_key}/{*repo_path}",
            delete(handlers::skills::uninstall_skill),
        )
        // Unified Extensions catalog + standalone MCP configuration.
        .route("/extensions/explore", get(handlers::extensions::explore))
        .route("/extensions/mcp", post(handlers::extensions::create_mcp))
        .route(
            "/extensions/mcp/display-name",
            put(handlers::extensions::update_mcp_display_name),
        )
        .route(
            "/extensions/mcp/connection",
            post(handlers::mcp_connections::status),
        )
        .route(
            "/extensions/mcp/probe",
            post(handlers::mcp_connections::probe),
        )
        .route(
            "/extensions/mcp/package/probe",
            post(handlers::mcp_connections::probe_package),
        )
        .route(
            "/extensions/mcp/package/probe/{id}",
            get(handlers::mcp_connections::package_status)
                .delete(handlers::mcp_connections::cancel_package),
        )
        .route(
            "/extensions/mcp/authorize",
            post(handlers::mcp_connections::authorize),
        )
        .route(
            "/extensions/mcp/disconnect",
            post(handlers::mcp_connections::disconnect),
        )
        .route(
            "/extensions/mcp/auth/{id}",
            get(handlers::mcp_connections::flow_status).delete(handlers::mcp_connections::cancel),
        )
        .route(
            "/extensions/mcp/auth/{id}/callback",
            post(handlers::mcp_connections::callback),
        )
        .route(
            "/extensions/mcp/install",
            get(handlers::extensions::list_mcp_installed).post(handlers::extensions::install_mcp),
        )
        .route(
            "/extensions/plugin/install",
            post(handlers::extensions::install_plugin),
        )
        .route(
            "/skills/local/{source}/{*repo_path}",
            delete(handlers::skills::delete_local_skill),
        )
        // Automations API
        .route(
            "/projects/{id}/automations",
            get(handlers::automations::list).post(handlers::automations::create),
        )
        .route(
            "/projects/{id}/automations/{aid}",
            get(handlers::automations::get)
                .put(handlers::automations::update)
                .delete(handlers::automations::delete),
        )
        .route(
            "/projects/{id}/automations/{aid}/trigger",
            post(handlers::automations::trigger),
        )
        .route(
            "/projects/{id}/automations/{aid}/runs",
            get(handlers::automations::list_runs),
        )
        .route(
            "/projects/{id}/automations/{aid}/runs/{run_id}/cancel",
            post(handlers::automations::cancel_run),
        )
        .route(
            "/projects/{id}/automations/{aid}/runs/{run_id}/finish",
            post(handlers::automations::finish_run),
        )
        .route(
            "/projects/{id}/automation-runs/ws",
            get(handlers::automations::run_updates_ws),
        )
        .route(
            "/projects/{id}/memory/config",
            get(handlers::memory::get_config).put(handlers::memory::update_config),
        )
        .route(
            "/projects/{id}/memory/overview",
            get(handlers::memory::overview),
        )
        .route(
            "/projects/{id}/memory/entities",
            get(handlers::memory::list_entities),
        )
        .route(
            "/projects/{id}/memory/entities/resolve",
            post(handlers::memory::resolve_entities),
        )
        .route(
            "/projects/{id}/memory/entities/{entity_id}",
            get(handlers::memory::get_entity).delete(handlers::memory::delete_entity),
        )
        .route(
            "/projects/{id}/memory/logs",
            get(handlers::memory::list_logs),
        )
        .route(
            "/projects/{id}/memory/logs/delete",
            post(handlers::memory::delete_logs),
        )
        .route(
            "/projects/{id}/memory/relations",
            get(handlers::memory::list_relations),
        )
        .route(
            "/projects/{id}/memory/runs/{run_id}/history",
            get(handlers::memory::run_history),
        )
        .route(
            "/projects/{id}/memory/runs/{run_id}",
            delete(handlers::memory::delete_run),
        )
        // Walkie-Talkie / Radio
        .route(
            "/radio/connect-info",
            get(handlers::walkie_talkie::connect_info),
        )
        .route("/radio/start", post(handlers::walkie_talkie::start_radio))
        .route("/radio/stop", post(handlers::walkie_talkie::stop_radio))
        .route("/radio/status", get(handlers::walkie_talkie::radio_status))
        .route(
            "/radio/activity",
            get(handlers::walkie_talkie::get_activity_snapshot),
        )
        .route(
            "/walkie-talkie/ws",
            get(handlers::walkie_talkie::ws_handler),
        )
        .route(
            "/radio/events/ws",
            get(handlers::walkie_talkie::radio_events_ws_handler),
        )
        // Tray composer: send a follow-up prompt to a chat. The phone hits the
        // same path on the radio server; the desktop tray webview hits it here.
        .route(
            "/tray/send-prompt",
            post(handlers::walkie_talkie::tray_send_prompt),
        )
        // Approve/deny a pending permission over HTTP — used by the phone
        // tray page (no Tauri bridge) and the main app's Dynamic Island
        // live-activity alert. The desktop tray popover itself goes through
        // the `tray_resolve_permission` Tauri command instead, so this was
        // never wired up until now.
        .route(
            "/tray/resolve-permission",
            post(handlers::walkie_talkie::tray_resolve_permission),
        )
        // Tray popover restart detection: fetched on every radio-WS (re)connect;
        // a changed boot id retires stale Running / NEEDS YOU cards.
        .route("/tray/boot", get(handlers::walkie_talkie::get_tray_boot))
        .route("/tray/chats", get(handlers::walkie_talkie::get_tray_chats))
        // Desktop tray mirrors its accumulated panel state here so a phone that
        // connects later seeds the full Running / NEEDS YOU / Done view.
        .route(
            "/tray/state",
            post(handlers::walkie_talkie::post_tray_state),
        );

    #[cfg(feature = "perf-monitor")]
    let v1 = v1.layer(middleware::from_fn(perf_middleware::perf_timing_middleware));

    v1
}

/// Serve embedded static files
async fn serve_embedded(uri: Uri, headers: HeaderMap) -> impl IntoResponse {
    let path = uri.path().trim_start_matches('/');
    // Every page of the app, and anything missing, is index.html.
    let found = FrontendAssets::get(path)
        .map(|file| (path, file))
        .or_else(|| FrontendAssets::get("index.html").map(|file| ("index.html", file)));
    match found {
        Some((path, file)) => frontend_files::embedded_file(path, file, &headers),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("Not Found"))
            .expect("build 404 HTTP response"),
    }
}

/// Check if embedded assets are available
pub fn has_embedded_assets() -> bool {
    FrontendAssets::get("index.html").is_some()
}

/// Serve the frontend for everything the API router doesn't answer.
/// Priority: external static_dir > embedded assets.
/// Static files are NOT auth-protected (SPA needs to load to show login page).
pub(crate) fn with_frontend(api_router: Router, static_dir: Option<PathBuf>) -> Router {
    if let Some(dir) = static_dir {
        let index_file = dir.join("index.html");
        let serve_dir = ServeDir::new(&dir).not_found_service(ServeFile::new(&index_file));
        let files = Router::new().fallback_service(serve_dir);
        api_router.fallback_service(frontend_files::deliver(files))
    } else if has_embedded_assets() {
        let files = Router::new().fallback(serve_embedded);
        api_router.fallback_service(frontend_files::deliver(files))
    } else {
        api_router
    }
}

/// Create the full router with static file serving and optional auth
pub fn create_router(
    static_dir: Option<PathBuf>,
    auth: Arc<ServerAuth>,
    remote_url: Option<String>,
) -> Router {
    // Unconditionally install the default CryptoProvider for Rustls
    // so that tokio-tungstenite TLS handshakes in proxy mode work flawlessly
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers([
            axum::http::HeaderName::from_static("x-grove-auth-error"),
            axum::http::HeaderName::from_static("x-grove-device-id"),
        ]);

    // `grove mobile` has no cross-origin clients: its own frontend is served
    // from the same origin, and the iOS app and remote GUI reach it through
    // server-side proxies. Plugin assets set their own CORS header.
    let mobile = auth.secret_key.is_some();

    let api_router = if let Some(remote) = remote_url {
        create_proxy_router(remote)
    } else {
        let api_router = create_api_router();

        // Auth endpoints are NOT protected by middleware
        let auth_router = Router::new()
            .route("/auth/info", get(auth::auth_info))
            .layer(middleware::from_fn(device_auth::no_store))
            .with_state(auth.clone());

        let device_router = Router::new()
            .route("/auth/login", post(device_auth::login))
            .route("/auth/session", get(device_auth::bound_session))
            .route("/auth/trust", post(device_auth::trust))
            .route("/auth/logout", post(device_auth::logout))
            .route("/auth/devices", get(device_auth::list))
            .route(
                "/auth/devices/{id}",
                patch(device_auth::rename).delete(device_auth::revoke),
            )
            .layer(middleware::from_fn_with_state(
                auth.clone(),
                device_auth::local_origin_guard,
            ))
            .layer(middleware::from_fn_with_state(
                auth.clone(),
                auth::auth_middleware,
            ))
            .layer(middleware::from_fn(device_auth::no_store))
            .with_state(auth.clone());

        // Protected API routes get the HMAC auth layer.
        let protected_api = api_router.layer(middleware::from_fn_with_state(
            auth.clone(),
            auth::auth_middleware,
        ));

        // Browser-native iframe, module, style, and image requests cannot add
        // Grove's per-request HMAC headers (and opaque-origin module requests
        // do not reliably carry cookies). An authenticated handshake therefore
        // mints a narrow path capability used only by this read-only route.
        let plugin_asset_session = Router::new()
            .route(
                "/plugins/{id}/asset-session",
                post(handlers::plugins::create_plugin_asset_session),
            )
            .layer(middleware::from_fn_with_state(
                auth.clone(),
                auth::auth_middleware,
            ))
            .with_state(auth.clone());
        let plugin_assets = Router::new()
            .route(
                "/plugin-assets/{token}/{id}/{*path}",
                get(handlers::plugins::serve_plugin_session_asset),
            )
            // Frames can't sign here either; the token is checked over there.
            .route(
                "/machines/{id}/via/api/v1/plugin-assets/{*rest}",
                get(handlers::machines::via),
            )
            .with_state(auth.clone());

        // The same for the page of an App.
        let app_session = Router::new()
            .route("/apps/{id}/session", post(handlers::apps::create_session))
            .layer(middleware::from_fn_with_state(
                auth.clone(),
                auth::auth_middleware,
            ))
            .with_state(auth.clone());
        let app_assets = Router::new()
            .route(
                "/app-assets/{token}/{id}/{base}/{*path}",
                get(handlers::apps::serve_asset),
            )
            .route(
                "/machines/{id}/via/api/v1/app-assets/{*rest}",
                get(handlers::machines::via),
            )
            .with_state(auth.clone());

        // The same for the files a design page loads from its sandboxed frame.
        let design_session = Router::new()
            .route(
                "/projects/{id}/tasks/{taskId}/designs/session",
                post(handlers::tasks::create_design_session),
            )
            .route(
                "/projects/{id}/design-system",
                get(handlers::tasks::get_design_system),
            )
            .route(
                "/projects/{id}/design-system/pages/{file}",
                get(handlers::tasks::get_design_system_page),
            )
            .layer(middleware::from_fn_with_state(
                auth.clone(),
                auth::auth_middleware,
            ))
            .with_state(auth.clone());
        let design_files = Router::new()
            .route(
                "/design-files/{token}/{project}/{task}/{*path}",
                get(handlers::tasks::serve_design_file),
            )
            .route(
                "/design-files/system/{token}/{project}/system/{*path}",
                get(handlers::tasks::serve_design_system_file),
            )
            .route(
                "/machines/{id}/via/api/v1/design-files/{*rest}",
                get(handlers::machines::via),
            )
            .with_state(auth.clone());

        // What a share link opens. The token picks the Task and a visitor key
        // says who is looking, so these sit outside the auth layer.
        let share_links = Router::new()
            .route("/share/{token}", get(handlers::shares::public_info))
            .route("/share/{token}/join", post(handlers::shares::public_join))
            .route("/share/{token}/open", post(handlers::shares::public_open))
            .route("/share/{token}/diff", get(handlers::shares::public_diff))
            .route(
                "/share/{token}/diff/file",
                get(handlers::shares::public_file_diff),
            )
            .route(
                "/share/{token}/diff/content",
                get(handlers::shares::public_file_content),
            )
            .route("/share/{token}/files", get(handlers::shares::public_files))
            .route(
                "/share/{token}/designs",
                get(handlers::shares::public_designs),
            )
            .route(
                "/share/{token}/designs/{design}/pages/{file}",
                get(handlers::shares::public_design_page),
            )
            .route(
                "/share/{token}/sketches",
                get(handlers::shares::public_sketches),
            )
            .route(
                "/share/{token}/sketches/{sketch}/scene",
                get(handlers::shares::public_sketch_scene),
            )
            .route(
                "/share/{token}/design-files/{visitor}/{pass}/{*path}",
                get(handlers::shares::public_design_file),
            )
            .route(
                "/share/{token}/files/preview",
                get(handlers::shares::public_file_preview),
            )
            .route(
                "/share/{token}/files/download",
                get(handlers::shares::public_file_download),
            )
            .route(
                "/share/{token}/comments",
                get(handlers::shares::public_comments).post(handlers::shares::public_add_comment),
            )
            .route(
                "/share/{token}/comments/{id}",
                patch(handlers::shares::public_edit_comment)
                    .delete(handlers::shares::public_delete_comment),
            )
            .route(
                "/share/{token}/comments/{id}/replies",
                post(handlers::shares::public_add_reply),
            )
            .route(
                "/share/{token}/comments/{id}/replies/{reply}",
                patch(handlers::shares::public_edit_reply)
                    .delete(handlers::shares::public_delete_reply),
            )
            .route(
                "/share/{token}/events",
                get(handlers::shares::public_events),
            )
            .layer(DefaultBodyLimit::max(256 * 1024))
            .layer(middleware::from_fn(device_auth::no_store))
            .with_state(auth.clone());

        // OAuth / QR registration callback. Platform message transport remains
        // entirely inside the plugin backend.
        let connect_provider_ingress = Router::new()
            .route(
                "/connect-provider-callbacks/{plugin_id}/{provider_id}/{flow_id}",
                any(handlers::connects::provider_registration_callback),
            )
            .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

        // Host calls from plugin MCP processes carry their own per-plugin token.
        let plugin_process_host = Router::new().route(
            "/plugin-host/{id}",
            post(handlers::plugins::process_host_call),
        );

        // CSRF guard wraps EVERYTHING under /api/v1 — including auth_router, so
        // the sign-in endpoints can't be probed cross-origin. Sec-Fetch-Site / Origin /
        // Referer are checked for non-safe methods; safe methods (GET/HEAD/OPTIONS,
        // including WebSocket upgrades and CORS preflight) pass through.
        Router::new()
            .nest("/api/v1", protected_api)
            .nest("/api/v1", plugin_asset_session)
            .nest("/api/v1", plugin_assets)
            .nest("/api/v1", app_session)
            .nest("/api/v1", app_assets)
            .nest("/api/v1", design_session)
            .nest("/api/v1", design_files)
            .nest("/api/v1", plugin_process_host)
            .nest("/api/v1", connect_provider_ingress)
            .nest("/api/v1", share_links)
            .nest("/api/v1", auth_router)
            .nest("/api/v1", device_router)
            // Same-machine intake (grove hooks CLI, the agent's grove mcp).
            // Sits outside the auth layer on purpose — see report_hook's docs.
            .nest(
                "/api/v1",
                Router::new()
                    .route("/hooks/report", post(handlers::hooks::report_hook))
                    .route(
                        "/comments/changed",
                        post(handlers::hooks::report_comments_changed),
                    ),
            )
            .route("/api/{*path}", any(api_not_found))
            .layer(middleware::from_fn(csrf::csrf_middleware))
            // Grove MCP checks its own tokens; its OAuth endpoints are public.
            .merge(handlers::grove_mcp_auth::public_router())
            .merge(handlers::mcp_connections::public_router())
    };

    let router =
        with_frontend(api_router, static_dir).layer(middleware::from_fn(app_window_policy));
    let router = if mobile {
        router.layer(middleware::from_fn(frame_guard_middleware))
    } else {
        router.layer(cors)
    };
    router.layer(middleware::from_fn(
        crate::apps::sign_in::files_with_cookies,
    ))
}

/// The page of an App may not lead its frame to another site: that would carry
/// what it holds there. Only the page around the frame can forbid it. An App
/// on a paired machine is framed from that machine's port here.
async fn app_window_policy(request: Request, next: Next) -> impl IntoResponse {
    let window = request.uri().path().starts_with("/apps/");
    let mut response = next.run(request).await;
    if window {
        let policy = window_policy(&crate::machines::proxy::window_origins());
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    response
}

fn window_policy(machines: &[String]) -> header::HeaderValue {
    let frames: String = machines.iter().map(|origin| format!(" {origin}")).collect();
    header::HeaderValue::from_str(&format!("frame-src 'self'{frames}; frame-ancestors 'self'"))
        .unwrap_or_else(|_| {
            header::HeaderValue::from_static("frame-src 'self'; frame-ancestors 'self'")
        })
}

/// Keep other sites from framing Grove (clickjacking). Grove frames only its
/// own content: review previews and plugin panels. Responses that already
/// carry a CSP, such as sandboxed plugin assets, keep theirs.
async fn frame_guard_middleware(request: Request, next: Next) -> impl IntoResponse {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::X_FRAME_OPTIONS,
        header::HeaderValue::from_static("SAMEORIGIN"),
    );
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            header::HeaderValue::from_static("frame-ancestors 'self'"),
        );
    }
    response
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAuthorization {
    pub signing_key: String,
    // None is used only when connecting to a legacy backend without devices.
    pub device_id: Option<String>,
}

static PROXY_REMOTE_AUTH: std::sync::Mutex<Option<RemoteAuthorization>> =
    std::sync::Mutex::new(None);

/// Only called from the GUI shell today; non-gui builds compile the signing
/// machinery for `grove web --remote-url` but have no caller for this.
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub fn set_proxy_remote_auth(authorization: Option<RemoteAuthorization>) {
    if let Ok(mut slot) = PROXY_REMOTE_AUTH.lock() {
        *slot = authorization.filter(|auth| !auth.signing_key.is_empty());
    }
}

pub fn proxy_remote_auth() -> Option<RemoteAuthorization> {
    PROXY_REMOTE_AUTH.lock().ok().and_then(|slot| slot.clone())
}

/// Attach a fresh HMAC signature for the remote backend to a proxied
/// `/api/v1/gui/*` request, mirroring the wire format in `auth.rs`
/// (`{ts}|{nonce}|{METHOD}|{canonical_path}` sent via `x-*` headers).
fn sign_proxy_gui_action(
    mut builder: reqwest::RequestBuilder,
    method: &str,
    path: &str,
    query: Option<&str>,
    authorization: &RemoteAuthorization,
) -> reqwest::RequestBuilder {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    type HmacSha256 = Hmac<Sha256>;

    let ts = chrono::Utc::now().timestamp().to_string();
    let mut nonce_bytes = [0u8; 16];
    let nonce = if getrandom::getrandom(&mut nonce_bytes).is_ok() {
        hex::encode(nonce_bytes)
    } else {
        return builder;
    };
    let canonical = auth::canonical_path(path, query, &[]);
    let message = format!("{}|{}|{}|{}", ts, nonce, method, canonical);
    let mut mac = match HmacSha256::new_from_slice(authorization.signing_key.as_bytes()) {
        Ok(mac) => mac,
        Err(_) => return builder,
    };
    mac.update(message.as_bytes());
    let sig = hex::encode(mac.finalize().into_bytes());
    builder = builder.header("x-timestamp", ts);
    builder = builder.header("x-nonce", nonce);
    builder = builder.header("x-signature", sig);
    if let Some(id) = &authorization.device_id {
        builder = builder.header("x-device-id", id);
    }
    builder
}

/// Where a proxy forwards to.
pub(crate) struct ProxyTarget {
    pub url: String,
    /// Set when this side signs every request itself, rather than passing on
    /// what the frontend signed.
    pub signer: Option<ProxySigner>,
}

pub(crate) struct ProxySigner {
    /// `None` for a server without a passkey.
    pub authorization: Option<RemoteAuthorization>,
    /// Sent with every request, for a front door such as an access proxy.
    pub headers: Vec<(String, String)>,
}

/// Sign a WebSocket URL: the signature rides in the query, covering the rest
/// of it. Mirrors `appendHmacToUrl` in the frontend.
pub(crate) fn sign_ws_url(ws_url: &str, authorization: &RemoteAuthorization) -> String {
    use hmac::{Hmac, Mac};
    let Ok(mut url) = url::Url::parse(ws_url) else {
        return ws_url.to_string();
    };
    // A frontend signature for this server is no good over there: replace it.
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| !matches!(key.as_ref(), "device_id" | "ts" | "nonce" | "sig"))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    if let Some(id) = &authorization.device_id {
        url.query_pairs_mut().append_pair("device_id", id);
    }
    let canonical = auth::canonical_path(url.path(), url.query(), &["ts", "nonce", "sig"]);
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let nonce = auth::generate_secret_key();
    let Ok(mut mac) = Hmac::<sha2::Sha256>::new_from_slice(authorization.signing_key.as_bytes())
    else {
        return ws_url.to_string();
    };
    mac.update(format!("{timestamp}|{nonce}|GET|{canonical}").as_bytes());
    let signature = hex::encode(mac.finalize().into_bytes());
    url.query_pairs_mut()
        .append_pair("ts", &timestamp)
        .append_pair("nonce", &nonce)
        .append_pair("sig", &signature);
    url.to_string()
}

/// Create a router that proxies all WebSocket and HTTP requests to the remote server.
pub fn create_proxy_router(remote: String) -> Router {
    let target = Arc::new(ProxyTarget {
        url: remote,
        signer: None,
    });
    proxy_router(target.clone()).merge(
        Router::new()
            .route("/api/v1/gui/open-task", post(open_task_here))
            .route("/api/v1/machines/{id}/via/{*rest}", any(via_proxy_handler))
            .with_state(target),
    )
}

/// A banner this window drew was clicked. The window to open the Task in is
/// here, not where the server is.
async fn open_task_here(
    state: State<Arc<ProxyTarget>>,
    request: axum::extract::Request,
) -> axum::response::Response {
    #[cfg(feature = "gui")]
    if crate::cli::gui::TAURI_APP.get().is_some() {
        use axum::response::IntoResponse;
        return match axum::extract::Query::try_from_uri(request.uri()) {
            Ok(query) => handlers::hooks::handle_gui_open_task(query)
                .await
                .into_response(),
            Err(rejection) => rejection.into_response(),
        };
    }
    http_proxy_handler(state, request).await
}

/// Proxied paths carry both HTTP and every WebSocket route.
async fn via_proxy_handler(
    state: State<Arc<ProxyTarget>>,
    request: axum::extract::Request,
) -> axum::response::Response {
    use axum::extract::{FromRequestParts, Request};
    use axum::response::IntoResponse;

    let upgrading = request
        .headers()
        .get(axum::http::header::UPGRADE)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"));
    if !upgrading {
        return http_proxy_handler(state, request).await;
    }
    let (mut parts, body) = request.into_parts();
    match axum::extract::ws::WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(ws) => ws_proxy_handler(state, ws, Request::from_parts(parts, body)).await,
        Err(rejection) => rejection.into_response(),
    }
}

pub(crate) fn proxy_router(target: Arc<ProxyTarget>) -> Router {
    use axum::routing::any;

    // Every API path carries both HTTP and WebSockets, so a new WebSocket
    // route needs no entry here.
    Router::new()
        .route("/ws", any(ws_proxy_handler))
        .route("/api/v1/{*path}", any(via_proxy_handler))
        .with_state(target)
}

/// Handler specifically for proxying WebSockets.
async fn ws_proxy_handler(
    State(target): State<Arc<ProxyTarget>>,
    ws: axum::extract::ws::WebSocketUpgrade,
    req: axum::extract::Request,
) -> axum::response::Response {
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("");
    let remote_target = format!("{}{}", target.url.trim_end_matches('/'), path_and_query);
    let headers = req.headers().clone();
    handle_websocket_proxy(ws, remote_target, headers, target).await
}

/// One client per kind for every proxied request, so connections are kept
/// between them instead of set up again each time.
fn proxy_client(follow_redirects: bool) -> reqwest::Client {
    static FOLLOWING: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    static STOPPING: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let cell = if follow_redirects {
        &FOLLOWING
    } else {
        &STOPPING
    };
    cell.get_or_init(|| {
        let mut builder = reqwest::Client::builder().danger_accept_invalid_certs(true);
        if !follow_redirects {
            builder = builder.redirect(reqwest::redirect::Policy::none());
        }
        builder.build().unwrap_or_else(|_| reqwest::Client::new())
    })
    .clone()
}

/// Handler for proxying normal HTTP requests.
pub(crate) async fn http_proxy_handler(
    State(target): State<Arc<ProxyTarget>>,
    req: axum::extract::Request,
) -> axum::response::Response {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_default();
    let remote_target = format!("{}{}", target.url.trim_end_matches('/'), path_and_query);

    let method = req.method().clone();
    let headers = req.headers().clone();
    // Native banner actions have no signature. Preserve signatures supplied
    // by frontend callers, and sign native actions with the current device.
    let remote_authorization = if let Some(signer) = &target.signer {
        signer.authorization.clone()
    } else if req.uri().path().starts_with("/api/v1/gui/")
        && !headers.contains_key("x-signature")
        && !headers.contains_key("x-device-id")
    {
        proxy_remote_auth()
    } else {
        None
    };
    let sig_path = req.uri().path().to_string();
    let sig_query = req.uri().query().map(str::to_string);
    let body = req.into_body();

    // A redirect to a signing proxy is a sign-in page, never an API answer.
    let client = proxy_client(target.signer.is_none());

    let mut builder = client.request(method.clone(), &remote_target);

    // Only attach body if the method expects one. Standard proxy gateways (Nginx, Cloudflare)
    // will return 400 Bad Request if we send a chunked/empty body stream on GET/HEAD.
    if method == axum::http::Method::POST
        || method == axum::http::Method::PUT
        || method == axum::http::Method::PATCH
        || method == axum::http::Method::DELETE
    {
        let reqwest_body = reqwest::Body::wrap_stream(body.into_data_stream());
        builder = builder.body(reqwest_body);
    }

    // Copy original headers (except Host, Sec-WebSocket-*, Origin, Referer, and Sec-Fetch-Site which might interfere)
    for (key, value) in headers.iter() {
        let key_str = key.as_str();
        let is_sig_header = remote_authorization.is_some()
            && (key_str.eq_ignore_ascii_case("x-timestamp")
                || key_str.eq_ignore_ascii_case("x-nonce")
                || key_str.eq_ignore_ascii_case("x-signature")
                || key_str.eq_ignore_ascii_case("x-device-id"));
        // A signing proxy talks for itself: cookies here are this origin's.
        let is_local_cookie = target.signer.is_some() && key_str.eq_ignore_ascii_case("cookie");
        if !is_sig_header
            && !is_local_cookie
            && !key_str.eq_ignore_ascii_case("host")
            && !key_str.starts_with("sec-websocket-")
            && !key_str.eq_ignore_ascii_case("origin")
            && !key_str.eq_ignore_ascii_case("referer")
            && !key_str.eq_ignore_ascii_case("sec-fetch-site")
        {
            builder = builder.header(key.clone(), value.clone());
        }
    }

    // Rewrite Origin, Referer, and Sec-Fetch-Site to match the remote host to bypass CSRF guards
    if let Ok(parsed_url) = url::Url::parse(&remote_target) {
        if let Some(host) = parsed_url.host_str() {
            let scheme = parsed_url.scheme();
            let port_str = parsed_url
                .port()
                .map(|p| format!(":{}", p))
                .unwrap_or_default();
            let remote_origin = format!("{}://{}{}", scheme, host, port_str);
            builder = builder.header("origin", &remote_origin);
            builder = builder.header("referer", format!("{}/", remote_origin));
            builder = builder.header("sec-fetch-site", "same-origin");
        }
    }

    if let Some(signer) = &target.signer {
        for (name, value) in &signer.headers {
            builder = builder.header(name, value);
        }
    }

    if let Some(authorization) = &remote_authorization {
        builder = sign_proxy_gui_action(
            builder,
            method.as_str(),
            &sig_path,
            sig_query.as_deref(),
            authorization,
        );
    }

    match builder.send().await {
        Ok(resp) if target.signer.is_some() && resp.status().is_redirection() => (
            StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({"message": "This machine needs you to sign in again"})),
        )
            .into_response(),
        Ok(resp) => {
            let status = resp.status();
            let resp_headers = resp.headers().clone();

            // Convert reqwest body to axum body
            let body = axum::body::Body::from_stream(resp.bytes_stream());

            let mut axum_resp = axum::response::Response::new(body);
            *axum_resp.status_mut() = status;
            *axum_resp.headers_mut() = resp_headers;
            axum_resp
        }
        Err(e) => {
            eprintln!("Proxy HTTP error to {}: {:?}", remote_target, e);
            (StatusCode::BAD_GATEWAY, format!("Proxy error: {}", e)).into_response()
        }
    }
}

/// Upgrades the client connection and proxies WebSocket frames bi-directionally to the remote server.
async fn handle_websocket_proxy(
    ws_upgrade: axum::extract::ws::WebSocketUpgrade,
    remote_target: String,
    headers: axum::http::HeaderMap,
    target: Arc<ProxyTarget>,
) -> axum::response::Response {
    use futures::SinkExt;
    use futures::StreamExt;

    // Convert http(s) to ws(s) URL
    let ws_url = if remote_target.starts_with("https://") {
        remote_target.replacen("https://", "wss://", 1)
    } else if remote_target.starts_with("http://") {
        remote_target.replacen("http://", "ws://", 1)
    } else {
        remote_target
    };
    let ws_url = match target
        .signer
        .as_ref()
        .and_then(|signer| signer.authorization.as_ref())
    {
        Some(authorization) => sign_ws_url(&ws_url, authorization),
        None => ws_url,
    };

    ws_upgrade.on_upgrade(move |client_ws| async move {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let mut request = match ws_url.as_str().into_client_request() {
            Ok(r) => r,
            Err(e) => {
                eprintln!("Failed to build WebSocket request for {}: {}", ws_url, e);
                return;
            }
        };

        // Copy relevant headers for authentication
        if let Some(auth) = headers.get("authorization") {
            request.headers_mut().insert("authorization", auth.clone());
        }
        if target.signer.is_none() {
            if let Some(cookie) = headers.get("cookie") {
                request.headers_mut().insert("cookie", cookie.clone());
            }
        }
        if let Some(sec_ws_protocol) = headers.get("sec-websocket-protocol") {
            request
                .headers_mut()
                .insert("sec-websocket-protocol", sec_ws_protocol.clone());
        }
        if let Some(signer) = &target.signer {
            for (name, value) in &signer.headers {
                if let (Ok(name), Ok(value)) = (
                    axum::http::HeaderName::from_bytes(name.as_bytes()),
                    axum::http::HeaderValue::from_str(value),
                ) {
                    request.headers_mut().insert(name, value);
                }
            }
        }

        let remote_conn = match tokio_tungstenite::connect_async(request).await {
            Ok((ws_stream, _)) => ws_stream,
            Err(e) => {
                eprintln!("Failed to connect to remote WebSocket {}: {}", ws_url, e);
                return;
            }
        };

        // Bi-directionally copy messages
        let (mut client_write, mut client_read) = client_ws.split();
        let (mut remote_write, mut remote_read) = remote_conn.split();

        let client_to_remote = async {
            while let Some(msg) = client_read.next().await {
                match msg {
                    Ok(m) => {
                        let mapped = match m {
                            axum::extract::ws::Message::Text(t) => {
                                tokio_tungstenite::tungstenite::Message::Text(t.as_str().into())
                            }
                            axum::extract::ws::Message::Binary(b) => {
                                tokio_tungstenite::tungstenite::Message::Binary(b)
                            }
                            axum::extract::ws::Message::Ping(p) => {
                                tokio_tungstenite::tungstenite::Message::Ping(p)
                            }
                            axum::extract::ws::Message::Pong(p) => {
                                tokio_tungstenite::tungstenite::Message::Pong(p)
                            }
                            axum::extract::ws::Message::Close(_) => {
                                tokio_tungstenite::tungstenite::Message::Close(None)
                            }
                        };
                        if let Err(e) = remote_write.send(mapped).await {
                            eprintln!("Error sending to remote WS: {}", e);
                            break;
                        }
                    }
                    Err(e) => {
                        eprintln!("Error reading from client WS: {}", e);
                        break;
                    }
                }
            }
        };

        let remote_to_client = async {
            while let Some(msg) = remote_read.next().await {
                match msg {
                    Ok(m) => {
                        let mapped = match m {
                            tokio_tungstenite::tungstenite::Message::Text(t) => {
                                axum::extract::ws::Message::Text(
                                    axum::extract::ws::Utf8Bytes::from(t.as_str()),
                                )
                            }
                            tokio_tungstenite::tungstenite::Message::Binary(b) => {
                                axum::extract::ws::Message::Binary(b)
                            }
                            tokio_tungstenite::tungstenite::Message::Ping(p) => {
                                axum::extract::ws::Message::Ping(p)
                            }
                            tokio_tungstenite::tungstenite::Message::Pong(p) => {
                                axum::extract::ws::Message::Pong(p)
                            }
                            tokio_tungstenite::tungstenite::Message::Close(_) => {
                                axum::extract::ws::Message::Close(None)
                            }
                            tokio_tungstenite::tungstenite::Message::Frame(_) => continue,
                        };
                        if let Err(e) = client_write.send(mapped).await {
                            eprintln!("Error sending to client WS: {}", e);
                            break;
                        }
                    }
                    Err(e) => {
                        eprintln!("Error reading from remote WS: {}", e);
                        break;
                    }
                }
            }
        };

        tokio::select! {
            _ = client_to_remote => {}
            _ = remote_to_client => {}
        }
    })
}

/// Find the grove-web dist directory
pub fn find_static_dir() -> Option<PathBuf> {
    // Try relative to current executable
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Check for grove-web/dist relative to exe
            let dist_path = exe_dir.join("grove-web").join("dist");
            if dist_path.exists() {
                return Some(dist_path);
            }
            // Check for dist in same directory
            let dist_path = exe_dir.join("dist");
            if dist_path.exists() {
                return Some(dist_path);
            }
        }
    }

    // Try relative to current working directory
    let cwd_dist = PathBuf::from("grove-web/dist");
    if cwd_dist.exists() {
        return Some(cwd_dist);
    }

    // Try relative to project root (for development)
    if let Ok(manifest_dir) = std::env::var("CARGO_MANIFEST_DIR") {
        let project_dist = PathBuf::from(manifest_dir).join("grove-web").join("dist");
        if project_dist.exists() {
            return Some(project_dist);
        }
    }

    None
}

/// Try binding to a port, automatically incrementing if already in use.
/// Tries up to `max_attempts` ports starting from `start_port`.
pub async fn bind_with_fallback(
    host: &str,
    start_port: u16,
    max_attempts: u16,
) -> std::io::Result<(tokio::net::TcpListener, u16)> {
    for offset in 0..max_attempts {
        let port = start_port + offset;
        let addr = format!("{}:{}", host, port);
        match tokio::net::TcpListener::bind(&addr).await {
            Ok(listener) => return Ok((listener, port)),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && offset + 1 < max_attempts => {
                continue;
            }
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// Get the first non-loopback IPv4 LAN address (for QR code URL).
pub fn get_lan_ip() -> Option<String> {
    #[cfg(windows)]
    {
        windows_lan_ip()
    }
    #[cfg(not(windows))]
    unix_lan_ip()
}

/// The address Windows would route outward from. `connect` on a UDP socket only
/// picks a route; nothing is sent. Windows has no `ifconfig` or `ip`, and
/// `ipconfig` output is localized. The private targets cover a LAN with no
/// default gateway.
#[cfg(windows)]
fn windows_lan_ip() -> Option<String> {
    [
        "8.8.8.8:80",
        "192.168.0.1:80",
        "10.0.0.1:80",
        "172.16.0.1:80",
    ]
    .iter()
    .find_map(|target| {
        let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
        socket.connect(target).ok()?;
        let ip = socket.local_addr().ok()?.ip();
        (!ip.is_loopback() && !ip.is_unspecified()).then(|| ip.to_string())
    })
}

#[cfg(not(windows))]
fn unix_lan_ip() -> Option<String> {
    let output = std::process::Command::new("ifconfig")
        .output()
        .or_else(|_| {
            std::process::Command::new("ip")
                .args(["addr", "show"])
                .output()
        })
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let line = line.trim();
        // macOS: "inet 192.168.x.x netmask ..."
        // Linux: "inet 192.168.x.x/24 ..."
        if let Some(rest) = line.strip_prefix("inet ") {
            let addr = rest.split_whitespace().next().unwrap_or("");
            let addr = addr.split('/').next().unwrap_or(addr);
            if !addr.starts_with("127.") && !addr.is_empty() {
                // Validate it looks like an IPv4
                if addr.split('.').count() == 4 {
                    return Some(addr.to_string());
                }
            }
        }
    }
    None
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(|c| c == '[' || c == ']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// Determine the display host for URLs and QR codes.
///
/// - If bound to a concrete IP (not `0.0.0.0`), use that directly.
/// - If bound to `0.0.0.0`, prefer the detected LAN IP, else `"localhost"`.
fn display_host_for(bind_host: &str, lan_ip: Option<&str>) -> String {
    if bind_host != "0.0.0.0" {
        return bind_host.to_string();
    }
    lan_ip
        .map(|s| s.to_string())
        .unwrap_or_else(|| "localhost".to_string())
}

/// Start the Automation runtime shared by Web and the local desktop server.
/// Callers own the surrounding server lifecycle, so this is invoked once per
/// local Grove process before Automation endpoints can receive traffic.
pub fn start_automation_runtime() {
    crate::memory::register_automation_handlers();

    crate::automation::scheduler::spawn();
}

/// Initialize the local backend runtime shared by Web and GUI servers.
///
/// Listener binding, TLS, remote proxying, readiness signals, and process/UI
/// lifecycle stay with each surface. Everything that prepares the local Grove
/// backend belongs here so those surfaces cannot silently drift apart.
pub async fn initialize_local_server_runtime(port: u16) -> std::io::Result<()> {
    std::env::set_var("GROVE_PORT", port.to_string());
    if std::env::var_os("GROVE_PROTOCOL").is_none() {
        std::env::set_var("GROVE_PROTOCOL", "http");
    }
    // Record our loopback base so a plugin's MCP server (a node child process,
    // not an authenticated Grove client) knows where to POST events. Always
    // loopback — the MCP server runs on this same machine regardless of bind.
    crate::plugins::events::set_server_base(format!("http://127.0.0.1:{}", port));
    // `grove mcp serve` reads it from disk to reach this server.
    if let Err(error) = crate::storage::grove_mcp::local_token() {
        eprintln!("[startup] failed to write the Grove MCP token: {error}");
    }

    // Relay the aggregated Radio stream into plugin panels and backends holding
    // `chat:read`. Backends can consume it without a panel being open.
    crate::plugins::approval::migrate_approvals();
    crate::plugins::radio_bridge::spawn();
    // Skills reach every agent, so only approved plugins may keep theirs.
    crate::plugins::approval::sync_all_skills();
    // Apps: reload while an Agent edits them, and the Skill for building them.
    crate::apps::start();
    crate::apps::visitors::start();
    crate::apps::skill::sync();

    // Render OS notifications for the human at this machine (TUI/web/local
    // GUI). No-op under `grove mobile`, where the render flag is off before
    // this runs — attached frontends render instead (capability bit on
    // GET /api/v1/version).
    crate::notification_renderer::spawn();

    // Reconnect to paired machines.
    crate::machines::start(port);

    // Recover any installed_agents row stuck in `installing` — happens when
    // grove was killed mid-download. Marking them failed lets the user
    // retry from Marketplace instead of staring at a perpetual spinner.
    if let Err(e) = crate::storage::installed_agents::recover_orphaned_installing() {
        eprintln!(
            "[startup] failed to recover orphaned installing rows: {}",
            e
        );
    }

    // Default Agent onboarding runs once for new/upgrading installations.
    // After completion, startup no longer requires the onboarding registry
    // contract and must preserve user uninstalls and channel selections.
    //   1. resolve a complete registry snapshot only when onboarding is pending
    //   2. initialize the four product-owned Npx channels once
    //   3. scan every registry agent for local PATH installations
    //   4. only then choose valid defaults and expose the server
    let onboarding_completed =
        crate::storage::installed_agents::onboarding_completed().map_err(|e| {
            std::io::Error::other(format!("agent onboarding marker read failed: {}", e))
        })?;
    let startup_registry = if onboarding_completed {
        crate::storage::agent_registry::get()
    } else {
        // The GUI's background process starts after its launcher has already
        // created the data directory, so this marker is what tells it apart.
        crate::startup::mark_first_run();
        crate::startup::step("Getting the list of coding agents");
        crate::storage::agent_registry::get_for_auto_install()
            .await
            .map_err(|e| {
                std::io::Error::other(format!("agent registry initialization failed: {}", e))
            })?
    };
    crate::startup::step("Looking for coding agents on this computer");
    let download_registry = (!onboarding_completed).then(|| startup_registry.clone());
    tokio::task::spawn_blocking(move || -> crate::error::Result<usize> {
        crate::storage::installed_agents::reconcile_registry_state(&startup_registry)
    })
    .await
    .map_err(|e| std::io::Error::other(format!("agent onboarding task failed: {}", e)))?
    .map_err(|e| std::io::Error::other(format!("agent onboarding reconciliation failed: {}", e)))?;

    // Defaults are derived only after both managed and PATH channels have
    // converged, so first-run config cannot observe an empty database.
    if let Err(e) = crate::storage::installed_agents::drop_terminal_launch_channels() {
        eprintln!("[warning] Failed to drop terminal launch channels: {}", e);
    }
    std::thread::spawn(crate::storage::remove_edit_history_files);
    crate::acp::init_agent_defaults();
    // A first start also fetches the onboarding agents that only ship as a download.
    if let Some(registry) = download_registry {
        tokio::spawn(async move {
            crate::storage::installed_agents::install_onboarding_downloads(&registry).await;
        });
    }

    // Keep the registry fresh for long-running servers. Startup already has a
    // usable cache-backed snapshot, so these refreshes are non-blocking.
    tokio::spawn(async {
        crate::storage::agent_registry::update_at_startup().await;
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60 * 60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker.tick().await;
        loop {
            ticker.tick().await;
            crate::storage::agent_registry::refresh_if_stale().await;
        }
    });

    // Automation cron scheduler — fires while Grove is running. Missed runs
    // during downtime are not back-filled; the next fire window is the next
    // scheduled tick.
    start_automation_runtime();
    crate::connect::start();
    handlers::call::upgrade_at_startup();
    crate::buddy::delegations::start();
    crate::agent_graph::replies::start();
    crate::buddy::group::start();

    // Start the in-process agent_graph MCP listener (loopback-only). Failure to
    // bind is non-fatal — the rest of the server still boots; ACP sessions will
    // simply spawn without agent_graph tools available.
    if let Err(e) = crate::api::handlers::agent_graph_mcp::start_listener(
        crate::api::handlers::agent_graph_mcp::DEFAULT_BASE_PORT,
        crate::api::handlers::agent_graph_mcp::DEFAULT_MAX_ATTEMPTS,
    )
    .await
    {
        eprintln!(
            "[agent_graph_mcp] failed to bind listener: {} — agent_graph tools disabled",
            e
        );
    }

    init_file_watchers();

    if let Err(e) = crate::storage::taskgroups::ensure_system_groups() {
        eprintln!("[warning] Failed to ensure system groups: {}", e);
    }

    // Pre-build the Grove.app notification bundle (macOS only). The first run
    // compiles Swift, which takes 20s or more on a cold module cache, so it
    // must not hold up the window; the first notification waits for it instead.
    #[cfg(target_os = "macos")]
    std::thread::spawn(|| {
        crate::hooks::ensure_grove_app();
    });

    Ok(())
}

/// Start the web server (API + static files)
pub async fn start_server(
    host: &str,
    port: u16,
    static_dir: Option<PathBuf>,
    open_browser: bool,
    auth: Arc<ServerAuth>,
    tls_mode: crate::cli::web::TlsMode,
) -> std::io::Result<()> {
    auth.secure_cookies.store(
        auth.secret_key.is_some() && !matches!(&tls_mode, crate::cli::web::TlsMode::Off),
        std::sync::atomic::Ordering::Relaxed,
    );
    std::env::set_var(
        "GROVE_PROTOCOL",
        if auth.secret_key.is_some() && !matches!(&tls_mode, crate::cli::web::TlsMode::Off) {
            "https"
        } else {
            "http"
        },
    );
    initialize_local_server_runtime(port).await?;
    crate::startup::ready();

    let has_ui = static_dir.is_some() || has_embedded_assets();
    let app = create_router(static_dir, auth.clone(), None);

    let is_mobile = auth.secret_key.is_some();
    auth.trust_forwarded_proto.store(
        is_mobile && is_loopback_host(host),
        std::sync::atomic::Ordering::Relaxed,
    );
    if is_mobile {
        radio_server::disable();
    }

    // In HMAC mode the hooks-report endpoint authenticates same-machine CLIs
    // with a per-boot token instead of the mobile secret — mint and publish
    // it here so `grove hooks` can find it on disk.
    if is_mobile {
        if let Err(e) = handlers::hooks::provision_local_report_token() {
            eprintln!("[startup] failed to write local report token: {}", e);
        }
    }

    // ── TLS branch ───────────────────────────────────────────────────────
    if is_mobile && !matches!(tls_mode, crate::cli::web::TlsMode::Off) {
        // Rustls requires an explicit crypto provider
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

        let lan_ip = get_lan_ip();

        let (cert_pem, key_pem, tls_label) = match &tls_mode {
            crate::cli::web::TlsMode::Custom { cert, key } => {
                let c = std::fs::read_to_string(cert)
                    .map_err(|e| std::io::Error::other(format!("failed to read cert: {}", e)))?;
                let k = std::fs::read_to_string(key)
                    .map_err(|e| std::io::Error::other(format!("failed to read key: {}", e)))?;
                (c, k, "custom certificate")
            }
            _ => {
                let (c, k) = tls::ensure_cert(lan_ip.as_deref())?;
                (c, k, "self-signed")
            }
        };

        let tls_config = axum_server::tls_rustls::RustlsConfig::from_pem(
            cert_pem.into_bytes(),
            key_pem.into_bytes(),
        )
        .await
        .map_err(std::io::Error::other)?;

        let bind_addr: std::net::SocketAddr = format!("{}:{}", host, port)
            .parse()
            .map_err(|e| std::io::Error::other(format!("invalid bind address: {}", e)))?;
        let listener = std::net::TcpListener::bind(bind_addr)?;
        auth.initialize_device_auth(listener.local_addr()?)
            .map_err(std::io::Error::other)?;

        let display_host = display_host_for(host, lan_ip.as_deref());
        let base_url = format!("https://{}:{}", display_host, port);
        mobile_banner::present(auth.clone(), base_url, Some(tls_label));

        // Set env vars so handlers (e.g. connect_info) can discover port & protocol
        std::env::set_var("GROVE_PORT", port.to_string());
        std::env::set_var("GROVE_PROTOCOL", "https");
        // Same-machine CLIs (grove hooks reporter) must find this server even
        // though it isn't on the default port.
        crate::hooks::record_server_base_url(format!("https://127.0.0.1:{}", port));

        axum_server::from_tcp_rustls(listener, tls_config)?
            .serve(app.into_make_service())
            .await
            .map_err(std::io::Error::other)?;

        shutdown_file_watchers();
        return Ok(());
    }

    // ── Non-TLS branch ───────────────────────────────────────────────────
    let (listener, actual_port) = bind_with_fallback(host, port, 10).await?;
    crate::update::bound_port(port, actual_port);
    auth.initialize_device_auth(listener.local_addr()?)
        .map_err(std::io::Error::other)?;

    // Set env vars so handlers (e.g. connect_info) can discover port & protocol
    std::env::set_var("GROVE_PORT", actual_port.to_string());
    std::env::set_var("GROVE_PROTOCOL", "http");
    // Same-machine CLIs (grove hooks reporter) must find this server even
    // when the port fell back from the default 3001.
    crate::hooks::record_server_base_url(format!("http://127.0.0.1:{}", actual_port));

    if is_mobile {
        // Mobile mode: show LAN URL + HMAC info + QR code
        let lan_ip = get_lan_ip();
        let display_host = display_host_for(host, lan_ip.as_deref());
        let base_url = format!("http://{}:{}", display_host, actual_port);
        mobile_banner::present(auth.clone(), base_url, None);
    } else if has_ui {
        println!("Grove Web UI: http://localhost:{}", actual_port);
    } else {
        println!("Grove API server: http://localhost:{}/api/v1", actual_port);
        println!("(No static files found, API only mode)");
    }

    // Open browser (only for non-mobile modes; mobile uses QR code)
    if open_browser && has_ui && !is_mobile {
        let url = format!("http://localhost:{}", actual_port);
        tokio::spawn(async move {
            tokio::time::sleep(tokio::time::Duration::from_millis(300)).await;
            if let Err(error) = open::that(&url) {
                eprintln!("Failed to open browser: {error}");
            }
        });
    }

    // Graceful shutdown on Ctrl-C flushes FileWatcher data before exit.
    // A second Ctrl-C short-circuits the graceful wait and force-exits —
    // necessary because axum::serve keeps blocking while in-flight WebSocket
    // connections stay open (e.g. ACP stream, walkie-talkie), and browsers
    // won't close them on their own.
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            tokio::signal::ctrl_c().await.ok();
            shutdown_file_watchers();
            tokio::spawn(async {
                tokio::signal::ctrl_c().await.ok();
                // Process::exit skips Drop — flush FileWatcher buffers
                // explicitly so second-Ctrl-C doesn't lose pending writes.
                shutdown_file_watchers();
                std::process::exit(130);
            });
        })
        .await
        .map_err(std::io::Error::other)
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_app_window_frames_paired_machines_and_nothing_else() {
        assert_eq!(
            super::window_policy(&[]),
            "frame-src 'self'; frame-ancestors 'self'"
        );
        assert_eq!(
            super::window_policy(&["http://localhost:4100".into()]),
            "frame-src 'self' http://localhost:4100; frame-ancestors 'self'"
        );
    }

    #[test]
    fn signing_a_websocket_url_replaces_the_signature_it_carried() {
        let authorization = super::RemoteAuthorization {
            signing_key: "key".into(),
            device_id: Some("device-b".into()),
        };
        let signed = super::sign_ws_url(
            "ws://peer/api/v1/radio/events/ws?session=1&device_id=device-a&ts=1&nonce=n&sig=old",
            &authorization,
        );
        let url = url::Url::parse(&signed).unwrap();
        let count = |key: &str| url.query_pairs().filter(|(k, _)| k == key).count();
        for key in ["device_id", "ts", "nonce", "sig"] {
            assert_eq!(count(key), 1, "{key} in {signed}");
        }
        assert!(url
            .query_pairs()
            .any(|(k, v)| k == "device_id" && v == "device-b"));
        assert!(url.query_pairs().any(|(k, v)| k == "session" && v == "1"));
    }

    use super::*;
    use tower::ServiceExt;

    #[test]
    fn signed_websocket_urls_verify_on_the_server() {
        let server = auth::ServerAuth::hmac("signing-key".into(), false);
        let signed = sign_ws_url(
            "ws://devbox:3900/api/v1/machines/link?session=1",
            &RemoteAuthorization {
                signing_key: "signing-key".into(),
                device_id: None,
            },
        );
        let url = url::Url::parse(&signed).unwrap();
        let param = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .unwrap()
                .1
                .to_string()
        };
        let canonical = auth::canonical_path(url.path(), url.query(), &["ts", "nonce", "sig"]);
        assert_eq!(canonical, "/api/v1/machines/link?session=1");
        assert!(server.verify_signature(
            &param("ts"),
            &param("nonce"),
            "GET",
            &canonical,
            &param("sig"),
        ));
    }

    async fn auth_info_response(auth: ServerAuth) -> axum::response::Response {
        create_router(None, Arc::new(auth), None)
            .oneshot(
                axum::http::Request::builder()
                    .uri("/api/v1/auth/info")
                    .header(header::ORIGIN, "https://evil.example")
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn mobile_mode_allows_no_cross_origin_reads_and_cannot_be_framed() {
        let response = auth_info_response(ServerAuth::hmac("mobile-pass1".into(), false)).await;
        let headers = response.headers();
        assert!(headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
        assert_eq!(headers[header::X_FRAME_OPTIONS], "SAMEORIGIN");
        assert_eq!(
            headers[header::CONTENT_SECURITY_POLICY],
            "frame-ancestors 'self'"
        );
    }

    #[tokio::test]
    async fn local_web_mode_keeps_cors_for_the_dev_server() {
        let response = auth_info_response(ServerAuth::no_auth()).await;
        assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert!(response.headers().get(header::X_FRAME_OPTIONS).is_none());
    }

    #[tokio::test]
    async fn chat_attachment_accepts_requests_larger_than_default_body_limit() {
        let body =
            serde_json::json!({ "name": "test.mp4", "data": "A".repeat(2_400_000) }).to_string();
        let response = create_api_router()
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/projects/nonexistent-upload-test/tasks/task/chats/chat/attachments")
                    .header("content-type", "application/json")
                    .body(axum::body::Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        // The request reached the handler; the project intentionally does not exist.
        assert_eq!(response.status(), axum::http::StatusCode::NOT_FOUND);
    }
}
