//! Config API handlers

use axum::body::Body;
use axum::extract::Query;
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use crate::storage::config::{self, Config, CustomAgentServer, CustomLayoutConfig};

/// GET /api/v1/config response
#[derive(Debug, Serialize)]
pub struct ConfigResponse {
    pub theme: ThemeConfigDto,
    pub layout: LayoutConfigDto,
    pub web: WebConfigDto,
    pub auto_link: AutoLinkConfigDto,
    pub acp: AcpConfigDto,
    pub hooks: HooksConfigDto,
    pub notifications: NotificationsConfigDto,
    pub indexing: IndexingConfigDto,
    /// Terminal 模式使用的复用器 ("tmux" | "zellij")
    pub terminal_multiplexer: String,
    /// Server platform identifier ("macos" | "windows" | "linux"). Lets the
    /// frontend gate platform-specific UI (IDE picker, Terminal picker)
    /// without doing a separate `listApplications` round-trip.
    pub platform: &'static str,
    pub browser_control: BrowserControlConfigDto,
}

#[derive(Debug, Serialize)]
pub struct BrowserControlConfigDto {
    pub enabled: bool,
    pub auto_groups: bool,
    pub personal_browser: bool,
    pub personal_browser_bypass: bool,
    pub sensitive_tools: bool,
    pub computer_use: bool,
    pub computer_use_bypass: bool,
}

#[derive(Debug, Serialize)]
pub struct IndexingConfigDto {
    pub enabled: bool,
    pub disabled_languages: Vec<String>,
    /// Read-only list of languages the build understands. Patch ignores
    /// this field — adding/removing comes from the grove binary's
    /// compiled-in `Language` enum.
    pub supported_languages: Vec<SupportedLanguageDto>,
}

#[derive(Debug, Serialize)]
pub struct SupportedLanguageDto {
    pub id: String,
    pub display_name: &'static str,
    pub extensions: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct NotificationsConfigDto {
    pub tray_enabled: bool,
    pub tray_show_permission: bool,
    pub tray_show_done: bool,
    pub tray_show_running: bool,
    pub notification_enabled: bool,
    pub notification_show_permission: bool,
    pub notification_show_elicitation: bool,
    pub notification_show_done: bool,
    pub notification_show_running: bool,
    pub menubar_shortcut: Option<String>,
    pub tray_done_retention: config::RetentionPolicy,
}

#[derive(Debug, Serialize)]
pub struct HooksConfigDto {
    pub response_sound_enabled: bool,
    pub response_sound: String,
    pub permission_sound_enabled: bool,
    pub permission_sound: String,
}

#[derive(Debug, Serialize)]
pub struct ThemeConfigDto {
    pub name: String,
    pub mode: String,
    pub light_theme: String,
    pub dark_theme: String,
    pub custom_themes: Vec<config::CustomThemeConfig>,
    pub app_icon: String,
}

#[derive(Debug, Serialize)]
pub struct LayoutConfigDto {
    pub default: String,
    /// JSON string of custom layouts array
    pub custom_layouts: Option<String>,
    /// Selected custom layout ID (when default="custom")
    pub selected_custom_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct WebConfigDto {
    pub ide: Option<String>,
    pub terminal: Option<String>,
    pub terminal_mode: Option<String>,
    pub workspace_layout: Option<String>,
    pub buddy_motion: Option<String>,
    pub send_mode: Option<String>,
    pub terminal_position: Option<String>,
    pub panel_order_coding: Option<Vec<String>>,
    pub panel_order_studio: Option<Vec<String>>,
    pub multi_machine: bool,
    pub setup_done: bool,
    pub show_hide_window_shortcut: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AutoLinkConfigDto {
    pub patterns: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct AcpConfigDto {
    pub agent_command: Option<String>,
    pub custom_agents: Vec<CustomAgentDto>,
    pub render_window_limit: u32,
    pub render_window_trigger: u32,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CustomAgentDto {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub agent_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_protocol_version: Option<u8>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// The plugin that adds this Custom Agent (read-only); never saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin: Option<AgentPluginRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentPluginRef {
    pub id: String,
    pub name: String,
}

impl From<&Config> for ConfigResponse {
    fn from(config: &Config) -> Self {
        Self {
            theme: ThemeConfigDto {
                name: config.theme.name.clone(),
                mode: config.theme.mode.clone(),
                light_theme: config.theme.light_theme.clone(),
                dark_theme: config.theme.dark_theme.clone(),
                custom_themes: config.theme.custom_themes.clone(),
                app_icon: config.theme.app_icon.clone(),
            },
            layout: LayoutConfigDto {
                default: config.layout.default.clone(),
                custom_layouts: config.layout.custom.as_ref().map(|c| c.tree.clone()),
                selected_custom_id: config.layout.selected_custom_id.clone(),
            },
            web: WebConfigDto {
                ide: config.web.ide.clone(),
                terminal: config.web.terminal.clone(),
                terminal_mode: Some(config.web.effective_terminal_mode().to_string()),
                workspace_layout: config.web.workspace_layout.clone(),
                buddy_motion: config.web.buddy_motion.clone(),
                send_mode: config.web.send_mode.clone(),
                terminal_position: config.web.terminal_position.clone(),
                panel_order_coding: config.web.panel_order_coding.clone(),
                panel_order_studio: config.web.panel_order_studio.clone(),
                multi_machine: config.web.multi_machine,
                setup_done: config.web.setup_done,
                show_hide_window_shortcut: config.web.show_hide_window_shortcut.clone(),
            },
            auto_link: AutoLinkConfigDto {
                patterns: config.auto_link.patterns.clone(),
            },
            acp: AcpConfigDto {
                agent_command: config.acp.agent_command.clone(),
                custom_agents: config
                    .acp
                    .custom_agents
                    .iter()
                    .map(|a| CustomAgentDto {
                        id: a.id.clone(),
                        name: a.name.clone(),
                        agent_type: a.agent_type.clone(),
                        command: a.command.clone(),
                        args: a.args.clone(),
                        url: a.url.clone(),
                        auth_header: a.auth_header.clone(),
                        acp_protocol_version: a.acp_protocol_version,
                        hidden: a.hidden,
                        plugin: None,
                        description: None,
                    })
                    .chain(
                        crate::plugins::custom_agents::available(&config.acp.custom_agents)
                            .into_iter()
                            .map(|c| CustomAgentDto {
                                id: c.server.id,
                                name: c.server.name,
                                agent_type: c.server.agent_type,
                                command: c.server.command,
                                args: c.server.args,
                                url: c.server.url,
                                auth_header: None,
                                acp_protocol_version: None,
                                hidden: false,
                                plugin: Some(AgentPluginRef {
                                    id: c.plugin_id,
                                    name: c.plugin_name,
                                }),
                                description: c.description,
                            }),
                    )
                    .collect(),
                render_window_limit: config.acp.render_window_limit,
                render_window_trigger: config.acp.render_window_trigger,
            },
            hooks: HooksConfigDto {
                response_sound_enabled: config.hooks.response_sound_enabled,
                response_sound: config.hooks.response_sound.clone(),
                permission_sound_enabled: config.hooks.permission_sound_enabled,
                permission_sound: config.hooks.permission_sound.clone(),
            },
            notifications: NotificationsConfigDto {
                tray_enabled: config.notifications.tray_enabled,
                tray_show_permission: config.notifications.tray_show_permission,
                tray_show_done: config.notifications.tray_show_done,
                tray_show_running: config.notifications.tray_show_running,
                notification_enabled: config.notifications.notification_enabled,
                notification_show_permission: config.notifications.notification_show_permission,
                notification_show_elicitation: config.notifications.notification_show_elicitation,
                notification_show_done: config.notifications.notification_show_done,
                notification_show_running: config.notifications.notification_show_running,
                menubar_shortcut: config.notifications.menubar_shortcut.clone(),
                tray_done_retention: config.notifications.tray_done_retention,
            },
            indexing: IndexingConfigDto {
                enabled: config.indexing.enabled,
                disabled_languages: config.indexing.disabled_languages.clone(),
                supported_languages: crate::symbols::Language::all()
                    .iter()
                    .map(|l| SupportedLanguageDto {
                        id: l.as_str().to_string(),
                        display_name: l.display_name(),
                        extensions: l.extensions().to_vec(),
                    })
                    .collect(),
            },
            terminal_multiplexer: config.terminal_multiplexer.to_string(),
            platform: current_platform(),
            browser_control: BrowserControlConfigDto {
                enabled: config.browser_control.enabled,
                auto_groups: config.browser_control.auto_groups,
                personal_browser: config.browser_control.personal_browser,
                personal_browser_bypass: config.browser_control.personal_browser_bypass,
                sensitive_tools: config.browser_control.sensitive_tools,
                computer_use: config.browser_control.computer_use,
                computer_use_bypass: config.browser_control.computer_use_bypass,
            },
        }
    }
}

/// PATCH /api/v1/config request
#[derive(Debug, Deserialize)]
pub struct ConfigPatchRequest {
    pub theme: Option<ThemeConfigPatch>,
    pub layout: Option<LayoutConfigPatch>,
    pub web: Option<WebConfigPatch>,
    pub auto_link: Option<AutoLinkConfigPatch>,
    pub acp: Option<AcpConfigPatch>,
    pub hooks: Option<HooksConfigPatch>,
    pub notifications: Option<NotificationsConfigPatch>,
    pub indexing: Option<IndexingConfigPatch>,
    pub browser_control: Option<BrowserControlConfigPatch>,
    /// Terminal 模式使用的复用器 ("tmux" | "zellij")
    pub terminal_multiplexer: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BrowserControlConfigPatch {
    pub enabled: Option<bool>,
    pub auto_groups: Option<bool>,
    pub personal_browser: Option<bool>,
    pub personal_browser_bypass: Option<bool>,
    pub sensitive_tools: Option<bool>,
    pub computer_use: Option<bool>,
    pub computer_use_bypass: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct IndexingConfigPatch {
    pub enabled: Option<bool>,
    /// Replaces the deny-list wholesale when present.
    pub disabled_languages: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct NotificationsConfigPatch {
    pub tray_enabled: Option<bool>,
    pub tray_show_permission: Option<bool>,
    pub tray_show_done: Option<bool>,
    pub tray_show_running: Option<bool>,
    pub notification_enabled: Option<bool>,
    pub notification_show_permission: Option<bool>,
    pub notification_show_elicitation: Option<bool>,
    pub notification_show_done: Option<bool>,
    pub notification_show_running: Option<bool>,
    /// `Some("")` clears the shortcut, `Some("Cmd+Shift+M")` sets it.
    pub menubar_shortcut: Option<String>,
    /// `Some(Forever)` / `Some(Expire{..})` sets; `None` leaves untouched.
    pub tray_done_retention: Option<config::RetentionPolicy>,
}

#[derive(Debug, Deserialize)]
pub struct HooksConfigPatch {
    pub response_sound_enabled: Option<bool>,
    pub response_sound: Option<String>,
    pub permission_sound_enabled: Option<bool>,
    pub permission_sound: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AcpConfigPatch {
    pub agent_command: Option<String>,
    pub custom_agents: Option<Vec<CustomAgentDto>>,
    pub render_window_limit: Option<u32>,
    pub render_window_trigger: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct ThemeConfigPatch {
    pub name: Option<String>,
    pub mode: Option<String>,
    pub light_theme: Option<String>,
    pub dark_theme: Option<String>,
    pub custom_themes: Option<Vec<config::CustomThemeConfig>>,
    pub app_icon: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LayoutConfigPatch {
    pub default: Option<String>,
    /// JSON string of custom layouts array
    pub custom_layouts: Option<String>,
    /// Selected custom layout ID (when default="custom")
    pub selected_custom_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WebConfigPatch {
    pub ide: Option<String>,
    pub terminal: Option<String>,
    pub terminal_mode: Option<String>,
    pub workspace_layout: Option<String>,
    pub buddy_motion: Option<String>,
    pub terminal_position: Option<String>,
    pub panel_order_coding: Option<Vec<String>>,
    pub panel_order_studio: Option<Vec<String>>,
    pub multi_machine: Option<bool>,
    pub setup_done: Option<bool>,
    pub send_mode: Option<String>,
    pub show_hide_window_shortcut: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AutoLinkConfigPatch {
    pub patterns: Option<Vec<String>>,
}

/// GET /api/v1/config
pub async fn get_config() -> Json<ConfigResponse> {
    let config = config::load_config();
    Json(ConfigResponse::from(&config))
}

/// PATCH /api/v1/config
pub async fn patch_config(
    Json(patch): Json<ConfigPatchRequest>,
) -> Result<Json<ConfigResponse>, StatusCode> {
    if patch
        .web
        .as_ref()
        .and_then(|web| web.buddy_motion.as_deref())
        .is_some_and(|motion| !matches!(motion, "lively" | "standard"))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if patch
        .web
        .as_ref()
        .and_then(|web| web.send_mode.as_deref())
        .is_some_and(|mode| !matches!(mode, "queue" | "interrupt"))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if patch
        .web
        .as_ref()
        .and_then(|web| web.terminal_position.as_deref())
        .is_some_and(|position| !matches!(position, "bottom" | "left"))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut config = config::edit_config().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let previous_agents =
        serde_json::to_value(&config.acp).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // Apply theme patch
    let mut theme_changed = false;
    if let Some(theme_patch) = patch.theme {
        if theme_patch
            .app_icon
            .as_deref()
            .is_some_and(|style| !crate::app_icons::is_valid_style(style))
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        if let Some(style) = theme_patch.app_icon {
            theme_changed |= config.theme.app_icon != style;
            config.theme.app_icon = style;
        }
        if let Some(name) = theme_patch.name {
            if config.theme.name != name {
                theme_changed = true;
                config.theme.name = name;
            }
        }
        if let Some(mode) = theme_patch.mode {
            if config.theme.mode != mode {
                theme_changed = true;
                config.theme.mode = mode;
            }
        }
        if let Some(light_theme) = theme_patch.light_theme {
            if config.theme.light_theme != light_theme {
                theme_changed = true;
                config.theme.light_theme = light_theme;
            }
        }
        if let Some(dark_theme) = theme_patch.dark_theme {
            if config.theme.dark_theme != dark_theme {
                theme_changed = true;
                config.theme.dark_theme = dark_theme;
            }
        }
        if let Some(custom_themes) = theme_patch.custom_themes {
            // Only flip theme_changed if the list actually differs from what's
            // on disk. Otherwise every Settings-page mount hydrates the same
            // value and triggers a redundant Radio ThemeChanged broadcast.
            if config.theme.custom_themes != custom_themes {
                theme_changed = true;
                config.theme.custom_themes = custom_themes;
            }
        }
    }

    // Apply layout patch
    if let Some(layout_patch) = patch.layout {
        if let Some(default) = layout_patch.default {
            config.layout.default = default;
        }
        if let Some(custom_layouts) = layout_patch.custom_layouts {
            if custom_layouts.is_empty() {
                config.layout.custom = None;
            } else {
                config.layout.custom = Some(CustomLayoutConfig {
                    tree: custom_layouts,
                });
            }
        }
        if layout_patch.selected_custom_id.is_some() {
            config.layout.selected_custom_id = layout_patch.selected_custom_id;
        }
    }

    // Apply terminal_multiplexer patch
    if let Some(mux_str) = patch.terminal_multiplexer {
        if let Ok(mux) = mux_str.parse::<config::TerminalMultiplexer>() {
            config.terminal_multiplexer = mux;
        }
    }

    // Apply web patch
    if let Some(web_patch) = patch.web {
        if web_patch.ide.is_some() {
            config.web.ide = web_patch.ide;
        }
        if web_patch.terminal.is_some() {
            config.web.terminal = web_patch.terminal;
        }
        if web_patch.terminal_mode.is_some() {
            config.web.terminal_mode = web_patch.terminal_mode;
        }
        if web_patch.workspace_layout.is_some() {
            config.web.workspace_layout = web_patch.workspace_layout;
        }
        if let Some(motion) = web_patch.buddy_motion {
            config.web.buddy_motion = Some(motion);
        }
        if let Some(multi_machine) = web_patch.multi_machine {
            config.web.multi_machine = multi_machine;
        }
        if let Some(setup_done) = web_patch.setup_done {
            config.web.setup_done = setup_done;
        }
        if let Some(position) = web_patch.terminal_position {
            config.web.terminal_position = Some(position);
        }
        if let Some(order) = web_patch.panel_order_coding {
            config.web.panel_order_coding = Some(order);
        }
        if let Some(order) = web_patch.panel_order_studio {
            config.web.panel_order_studio = Some(order);
        }
        if let Some(mode) = web_patch.send_mode {
            config.web.send_mode = Some(mode);
        }
        if let Some(shortcut) = web_patch.show_hide_window_shortcut {
            let shortcut = shortcut.trim().to_string();
            config.web.show_hide_window_shortcut = if shortcut.is_empty() {
                None
            } else {
                Some(shortcut)
            };
        }
    }

    // Apply auto_link patch
    if let Some(auto_link_patch) = patch.auto_link {
        if let Some(patterns) = auto_link_patch.patterns {
            config.auto_link.patterns = patterns;
        }
    }

    // Apply acp patch
    if let Some(acp_patch) = patch.acp {
        if acp_patch.agent_command.is_some() {
            config.acp.agent_command = acp_patch.agent_command;
        }
        if let Some(custom_agents) = acp_patch.custom_agents {
            // Plugins' Custom Agents come back with the list the client
            // read; they belong to the plugin, not to config.toml. One sent
            // back without its `plugin` tag is still the plugin's when it is
            // exactly what the plugin adds; anything else under that id is
            // the user's own, which wins over the plugin's.
            let from_plugins: Vec<CustomAgentServer> =
                crate::plugins::custom_agents::available(&config.acp.custom_agents)
                    .into_iter()
                    .map(|c| c.server)
                    .collect();
            config.acp.custom_agents = custom_agents
                .into_iter()
                .filter(|a| {
                    a.plugin.is_none()
                        && !from_plugins.iter().any(|p| {
                            p.id == a.id
                                && p.name == a.name
                                && p.agent_type == a.agent_type
                                && p.command == a.command
                                && p.args == a.args
                                && p.url == a.url
                        })
                })
                .map(|a| CustomAgentServer {
                    id: a.id,
                    name: a.name,
                    agent_type: a.agent_type,
                    command: a.command,
                    args: a.args,
                    url: a.url,
                    auth_header: a.auth_header,
                    acp_protocol_version: a
                        .acp_protocol_version
                        .filter(|version| matches!(version, 1 | 2)),
                    hidden: a.hidden,
                })
                .collect();
        }
        if let Some(limit) = acp_patch.render_window_limit {
            config.acp.render_window_limit = limit;
        }
        if let Some(trigger) = acp_patch.render_window_trigger {
            config.acp.render_window_trigger = trigger;
        }
        config.acp.normalize();
    }

    // Apply hooks patch
    if let Some(hooks_patch) = patch.hooks {
        if let Some(response_sound_enabled) = hooks_patch.response_sound_enabled {
            config.hooks.response_sound_enabled = response_sound_enabled;
        }
        if let Some(response_sound) = hooks_patch.response_sound {
            config.hooks.response_sound = response_sound;
        }
        if let Some(permission_sound_enabled) = hooks_patch.permission_sound_enabled {
            config.hooks.permission_sound_enabled = permission_sound_enabled;
        }
        if let Some(permission_sound) = hooks_patch.permission_sound {
            config.hooks.permission_sound = permission_sound;
        }
    }

    // Apply notifications patch
    if let Some(n) = patch.notifications {
        if let Some(v) = n.tray_enabled {
            config.notifications.tray_enabled = v;
        }
        if let Some(v) = n.tray_show_permission {
            config.notifications.tray_show_permission = v;
        }
        if let Some(v) = n.tray_show_done {
            config.notifications.tray_show_done = v;
        }
        if let Some(v) = n.tray_show_running {
            config.notifications.tray_show_running = v;
        }
        if let Some(v) = n.notification_enabled {
            config.notifications.notification_enabled = v;
        }
        if let Some(v) = n.notification_show_permission {
            config.notifications.notification_show_permission = v;
        }
        if let Some(v) = n.notification_show_elicitation {
            config.notifications.notification_show_elicitation = v;
        }
        if let Some(v) = n.notification_show_done {
            config.notifications.notification_show_done = v;
        }
        if let Some(v) = n.notification_show_running {
            config.notifications.notification_show_running = v;
        }
        if let Some(shortcut) = n.menubar_shortcut {
            let shortcut = shortcut.trim().to_string();
            config.notifications.menubar_shortcut = if shortcut.is_empty() {
                None
            } else {
                Some(shortcut)
            };
        }
        if let Some(policy) = n.tray_done_retention {
            // Clamp `value` to a sane range: 1..=365 days equivalent. The
            // front-end already enforces this, but defense-in-depth keeps a
            // malicious or buggy client from zeroing it out (which would prune
            // every done chat on the next apply).
            config.notifications.tray_done_retention = match policy {
                config::RetentionPolicy::Forever => config::RetentionPolicy::Forever,
                config::RetentionPolicy::Expire { value, unit } => {
                    let v = value.clamp(1, 8760); // 1 hour .. 365 days
                    config::RetentionPolicy::Expire { value: v, unit }
                }
            };
        }
    }

    // Apply indexing patch
    if let Some(i) = patch.indexing {
        if let Some(v) = i.enabled {
            config.indexing.enabled = v;
        }
        if let Some(langs) = i.disabled_languages {
            // Drop unknown languages so the deny-list doesn't accumulate
            // typos or stale entries from older clients.
            let known: std::collections::HashSet<&'static str> = crate::symbols::Language::all()
                .iter()
                .map(|l| l.as_str())
                .collect();
            config.indexing.disabled_languages = langs
                .into_iter()
                .filter(|l| known.contains(l.as_str()))
                .collect();
        }
    }

    // Apply browser_control patch
    if let Some(bc_patch) = patch.browser_control {
        if let Some(v) = bc_patch.enabled {
            config.browser_control.enabled = v;
        }
        if let Some(v) = bc_patch.auto_groups {
            config.browser_control.auto_groups = v;
        }
        if let Some(v) = bc_patch.personal_browser {
            config.browser_control.personal_browser = v;
        }
        if let Some(v) = bc_patch.sensitive_tools {
            config.browser_control.sensitive_tools = v;
        }
        if let Some(v) = bc_patch.personal_browser_bypass {
            config.browser_control.personal_browser_bypass = v;
        }
        if let Some(v) = bc_patch.computer_use_bypass {
            config.browser_control.computer_use_bypass = v;
        }
        if let Some(v) = bc_patch.computer_use {
            config.browser_control.computer_use = v;
        }
    }

    // Save config
    let config = config
        .save()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if serde_json::to_value(&config.acp).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        != previous_agents
    {
        crate::radio::publish(crate::radio::RadioEvent::AgentsChanged);
    }

    // Notify Radio clients if theme changed
    if theme_changed {
        use crate::radio::{publish as broadcast_radio_event, RadioEvent};
        // For "auto" mode, send the literal "auto" string so the Radio client
        // can resolve against ITS OWN system color scheme. Hardcoding a slot
        // id here would force every Radio client onto the desktop's guess
        // regardless of the device's actual dark/light preference.
        let name = match config.theme.mode.as_str() {
            "light" => config.theme.light_theme.clone(),
            "dark" => config.theme.dark_theme.clone(),
            _ => "auto".to_string(),
        };
        broadcast_radio_event(RadioEvent::ThemeChanged { name });
    }

    Ok(Json(ConfigResponse::from(&config)))
}

/// Application info for picker
#[derive(Debug, Serialize)]
pub struct AppInfo {
    pub name: String,
    pub path: String,
    /// Bundle identifier if available (e.g., "com.microsoft.VSCode")
    pub bundle_id: Option<String>,
}

/// Applications list response
#[derive(Debug, Serialize)]
pub struct ApplicationsResponse {
    pub apps: Vec<AppInfo>,
    /// Platform identifier: "macos", "windows", "linux"
    pub platform: &'static str,
}

/// Current platform identifier
fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

/// Windows has no application directory to scan, so look for the known command
/// of each editor and terminal. Terminals keep their command as the value:
/// opening one has per-terminal handling keyed on it.
fn windows_applications() -> Vec<AppInfo> {
    const EDITORS: &[(&str, &str)] = &[
        ("Visual Studio Code", "code"),
        ("Cursor", "cursor"),
        ("Windsurf", "windsurf"),
        ("Zed", "zed"),
        ("Sublime Text", "subl"),
        ("RustRover", "rustrover64"),
        ("WebStorm", "webstorm64"),
        ("IntelliJ IDEA", "idea64"),
        ("PyCharm", "pycharm64"),
        ("GoLand", "goland64"),
        ("CLion", "clion64"),
        ("PhpStorm", "phpstorm64"),
    ];
    const TERMINALS: &[(&str, &str)] = &[
        ("Windows Terminal", "wt"),
        ("PowerShell", "powershell"),
        ("Command Prompt", "cmd"),
    ];
    let app = |name: &str, path: String| AppInfo {
        name: name.to_string(),
        path,
        bundle_id: None,
    };
    let editors = EDITORS.iter().filter_map(|(name, command)| {
        let path = crate::check::resolve_program(command)?;
        Some(app(name, path.to_string_lossy().into_owned()))
    });
    let terminals = TERMINALS
        .iter()
        .filter(|(_, command)| crate::check::command_exists(command))
        .map(|(name, command)| app(name, command.to_string()));
    editors.chain(terminals).collect()
}

/// GET /api/v1/config/applications
/// List installed applications (for IDE/Terminal picker)
pub async fn list_applications() -> Json<ApplicationsResponse> {
    let platform = current_platform();

    if platform == "windows" {
        return Json(ApplicationsResponse {
            apps: windows_applications(),
            platform,
        });
    }
    if platform != "macos" {
        return Json(ApplicationsResponse {
            apps: Vec::new(),
            platform,
        });
    }

    // Sync FS work + parallel plist parsing — push off the tokio runtime.
    let apps = tokio::task::spawn_blocking(scan_macos_apps)
        .await
        .unwrap_or_default();

    Json(ApplicationsResponse { apps, platform })
}

fn scan_macos_apps() -> Vec<AppInfo> {
    use rayon::prelude::*;

    let app_dirs = [
        "/Applications",
        "/System/Applications",
        "/System/Applications/Utilities",
    ];
    let home_apps = dirs::home_dir().map(|h| h.join("Applications"));

    let mut entries: Vec<PathBuf> = Vec::new();
    for dir_path in app_dirs
        .iter()
        .map(|s| Path::new(*s))
        .chain(home_apps.iter().map(|p| p.as_path()))
    {
        if let Ok(rd) = std::fs::read_dir(dir_path) {
            for entry in rd.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|ext| ext == "app") {
                    entries.push(path);
                }
            }
        }
    }

    let mut apps: Vec<AppInfo> = entries
        .par_iter()
        .filter_map(|path| {
            let name = path.file_stem()?.to_str()?.to_string();
            let bundle_id = get_bundle_id(path);
            Some(AppInfo {
                name,
                path: path.to_string_lossy().to_string(),
                bundle_id,
            })
        })
        .collect();

    apps.sort_by_key(|a| a.name.to_lowercase());
    apps.dedup_by(|a, b| a.name == b.name);
    apps
}

/// Try to extract bundle identifier from app's Info.plist
fn get_bundle_id(app_path: &Path) -> Option<String> {
    read_plist_string(&app_path.join("Contents/Info.plist"), "CFBundleIdentifier")
}

/// Read a string-valued key from a plist file (in-process, no subprocess).
/// `plist::Value::from_file` already returns Err for missing files, so we
/// don't gate on `exists()` first — saves one stat per app.
fn read_plist_string(plist_path: &Path, key: &str) -> Option<String> {
    let value = plist::Value::from_file(plist_path).ok()?;
    let s = value.as_dictionary()?.get(key)?.as_string()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

// --- App Icon API ---

/// Query params for icon endpoint
#[derive(Debug, Deserialize)]
pub struct IconQuery {
    pub path: String,
}

/// GET /api/v1/config/applications/icon?path=<app_path>
/// Returns the app icon as a 64×64 PNG image
pub async fn get_app_icon(Query(query): Query<IconQuery>) -> Result<Response<Body>, StatusCode> {
    // Icon extraction relies on macOS-only `defaults` and `sips`. On other
    // platforms there is nothing to return — fail fast instead of spawning
    // missing binaries.
    if current_platform() != "macos" {
        return Err(StatusCode::NOT_FOUND);
    }

    let app_path = Path::new(&query.path);

    // L6: 防路径穿越 — 必须是绝对路径、规范化（无 `..`）、扩展名为 .app。
    // 这条 endpoint 把 path 喂给 sips/defaults 子进程，宽松校验有命令拼接风险。
    if !app_path.is_absolute() {
        return Err(StatusCode::BAD_REQUEST);
    }
    if app_path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if app_path.extension().and_then(|e| e.to_str()) != Some("app") {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !app_path.exists() {
        return Err(StatusCode::NOT_FOUND);
    }

    // Get bundle ID for better cache key
    let bundle_id = get_bundle_id(app_path);

    // Check disk cache first
    let cache_path = get_icon_cache_path(&query.path, bundle_id.as_deref());
    if let Some(png_data) = read_cached_icon(&cache_path, app_path) {
        return Ok(png_response(png_data));
    }

    // Create cache directory
    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    // Extract icon directly to cache path (no temp file needed)
    let png_data = extract_app_icon_to_file(app_path, &cache_path).ok_or(StatusCode::NOT_FOUND)?;

    Ok(png_response(png_data))
}

fn get_icon_cache_path(app_path_str: &str, bundle_id: Option<&str>) -> std::path::PathBuf {
    let cache_dir = crate::storage::grove_dir().join("cache").join("icons");

    // Priority 1: Use bundle ID if available (e.g., "com.apple.calculator.png")
    if let Some(id) = bundle_id {
        let safe_name = id.replace(['/', '\\', ':'], "_");
        return cache_dir.join(format!("{}.png", safe_name));
    }

    // Priority 2: Use app name from path (e.g., "Calculator.png")
    if let Some(app_name) = Path::new(app_path_str).file_stem().and_then(|s| s.to_str()) {
        let safe_name = app_name.replace(['/', '\\', ':', ' '], "_").to_lowercase();
        return cache_dir.join(format!("{}.png", safe_name));
    }

    // Fallback: Use hash of full path (should rarely happen)
    let mut hasher = DefaultHasher::new();
    app_path_str.hash(&mut hasher);
    let hash = hasher.finish();
    cache_dir.join(format!("{:x}.png", hash))
}

fn read_cached_icon(cache_path: &Path, app_path: &Path) -> Option<Vec<u8>> {
    let cache_meta = std::fs::metadata(cache_path).ok()?;
    let plist_path = app_path.join("Contents/Info.plist");
    let plist_meta = std::fs::metadata(&plist_path).ok()?;

    // Cache is valid if it's newer than the plist
    if cache_meta.modified().ok()? >= plist_meta.modified().ok()? {
        let data = std::fs::read(cache_path).ok()?;

        // Validate cached data is a valid PNG (check header and min size)
        if data.len() >= 8 && &data[0..8] == b"\x89PNG\r\n\x1a\n" {
            Some(data)
        } else {
            // Invalid cache, delete it
            let _ = std::fs::remove_file(cache_path);
            None
        }
    } else {
        // Stale cache, delete it
        let _ = std::fs::remove_file(cache_path);
        None
    }
}

fn png_response(data: Vec<u8>) -> Response<Body> {
    // Use shorter cache time (5 minutes) to allow quick updates during development
    // ETag based on content hash for cache validation
    let mut hasher = DefaultHasher::new();
    data.hash(&mut hasher);
    let etag = format!("\"{}\"", hasher.finish());

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/png")
        .header(header::CACHE_CONTROL, "public, max-age=300") // 5 minutes instead of 24 hours
        .header(header::ETAG, etag)
        .body(Body::from(data))
        .expect("build icon PNG response")
}

/// Extract app icon and write directly to the target file path
/// Returns the PNG data if successful
fn extract_app_icon_to_file(app_path: &Path, output_path: &Path) -> Option<Vec<u8>> {
    let resources_dir = app_path.join("Contents/Resources");

    if !resources_dir.exists() {
        return None;
    }

    // Read CFBundleIconFile (or CFBundleIconName) from Info.plist
    let plist_path = app_path.join("Contents/Info.plist");
    let icon_file_name = read_plist_string(&plist_path, "CFBundleIconFile")
        .or_else(|| read_plist_string(&plist_path, "CFBundleIconName"));

    // Try to find the .icns file
    let icns_path = if let Some(icon_name) = icon_file_name {
        // Ensure .icns extension
        let name_with_ext = if icon_name.ends_with(".icns") {
            icon_name.clone()
        } else {
            format!("{}.icns", icon_name)
        };

        let path = resources_dir.join(&name_with_ext);
        if path.exists() {
            Some(path)
        } else {
            // Try without .icns extension
            let alt_path = resources_dir.join(&icon_name);
            if alt_path.exists() {
                Some(alt_path)
            } else {
                None
            }
        }
    } else {
        None
    };

    // If we found an icon from plist, use it
    if let Some(path) = icns_path {
        return convert_icns_to_png(&path, output_path);
    }

    // Fallback: try to find any .icns file in Resources directory
    if let Ok(entries) = std::fs::read_dir(&resources_dir) {
        // First, try common icon names
        let common_names = ["AppIcon.icns", "app.icns", "icon.icns", "application.icns"];

        for name in &common_names {
            let path = resources_dir.join(name);
            if path.exists() {
                if let Some(data) = convert_icns_to_png(&path, output_path) {
                    return Some(data);
                }
            }
        }

        // If common names don't work, find the largest .icns file
        // (usually the main app icon is the largest)
        let mut icns_files: Vec<_> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension()?.to_str()? == "icns" {
                    let size = std::fs::metadata(&path).ok()?.len();
                    Some((path, size))
                } else {
                    None
                }
            })
            .collect();

        // Sort by size descending
        icns_files.sort_by_key(|b| std::cmp::Reverse(b.1));

        // Try the largest .icns file
        if let Some((path, _)) = icns_files.first() {
            if let Some(data) = convert_icns_to_png(path, output_path) {
                return Some(data);
            }
        }
    }

    None
}

/// Convert icns to PNG using a temporary file based on output_path
/// Prevents race conditions by using unique temp file per request
fn convert_icns_to_png(icns_path: &Path, output_path: &Path) -> Option<Vec<u8>> {
    if !icns_path.exists() {
        return None;
    }

    // Use output path + timestamp + PID to create unique temp file
    // This ensures no conflicts even with parallel requests for the same app
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("system time before UNIX epoch");
    let temp_path = output_path.with_extension(format!(
        "tmp.{}.{}.{}",
        std::process::id(),
        now.as_secs(),
        now.subsec_nanos()
    ));

    // Convert to temporary file
    let output = std::process::Command::new("sips")
        .args([
            "-s",
            "format",
            "png",
            "--resampleHeightWidth",
            "64",
            "64",
            &icns_path.to_string_lossy(),
            "--out",
            &temp_path.to_string_lossy(),
        ])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;

    if !output.status.success() {
        // Try alternative approach: extract without resizing
        let alt_output = std::process::Command::new("sips")
            .args([
                "-s",
                "format",
                "png",
                &icns_path.to_string_lossy(),
                "--out",
                &temp_path.to_string_lossy(),
            ])
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;

        if !alt_output.status.success() {
            let _ = std::fs::remove_file(&temp_path);
            return None;
        }
    }

    // Read the temporary file
    let data = std::fs::read(&temp_path).ok()?;

    // Validate PNG data (check PNG header)
    if data.len() < 8 || &data[0..8] != b"\x89PNG\r\n\x1a\n" {
        let _ = std::fs::remove_file(&temp_path);
        return None;
    }

    // Atomically move temp file to final location
    // If another thread already created the cache, this will overwrite it (idempotent)
    if std::fs::rename(&temp_path, output_path).is_err() {
        // Rename failed (maybe cross-device), try copy + delete
        let _ = std::fs::copy(&temp_path, output_path);
        let _ = std::fs::remove_file(&temp_path);
    }

    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{buddies::test_support::Store, database};

    #[tokio::test]
    async fn terminal_position_accepts_bottom_and_left_only() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let patch = |position: &str| {
            serde_json::from_value(serde_json::json!({"web":{"terminal_position":position}}))
                .unwrap()
        };
        let saved = patch_config(Json(patch("left"))).await.unwrap();
        assert_eq!(saved.0.web.terminal_position.as_deref(), Some("left"));
        assert_eq!(
            patch_config(Json(patch("top"))).await.err(),
            Some(StatusCode::BAD_REQUEST)
        );
    }

    #[tokio::test]
    async fn panel_orders_are_kept_apart_for_coding_and_studio() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let patch = |value: serde_json::Value| serde_json::from_value(value).unwrap();
        let coding = serde_json::json!({"web":{"panel_order_coding":["terminal","review"]}});
        patch_config(Json(patch(coding))).await.unwrap();
        let studio = serde_json::json!({"web":{"panel_order_studio":["sketch","design"]}});
        let saved = patch_config(Json(patch(studio))).await.unwrap();
        assert_eq!(
            saved.0.web.panel_order_coding,
            Some(vec!["terminal".to_string(), "review".to_string()])
        );
        assert_eq!(
            saved.0.web.panel_order_studio,
            Some(vec!["sketch".to_string(), "design".to_string()])
        );
    }

    #[tokio::test]
    async fn send_mode_accepts_its_two_modes_only() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let patch = |mode: &str| {
            serde_json::from_value(serde_json::json!({"web":{"send_mode":mode}})).unwrap()
        };
        let saved = patch_config(Json(patch("interrupt"))).await.unwrap();
        assert_eq!(saved.0.web.send_mode.as_deref(), Some("interrupt"));
        assert_eq!(
            patch_config(Json(patch("later"))).await.err(),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            config::load_config().web.send_mode.as_deref(),
            Some("interrupt")
        );
    }

    #[tokio::test]
    async fn buddy_motion_accepts_its_two_modes_only() {
        let _lock = database::test_lock().lock().await;
        let _store = Store::new();
        let patch = |motion: &str| {
            serde_json::from_value(serde_json::json!({"web":{"buddy_motion":motion}})).unwrap()
        };
        let saved = patch_config(Json(patch("standard"))).await.unwrap();
        assert_eq!(saved.0.web.buddy_motion.as_deref(), Some("standard"));
        assert_eq!(
            patch_config(Json(patch("wild"))).await.err(),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            config::load_config().web.buddy_motion.as_deref(),
            Some("standard")
        );
    }
}
