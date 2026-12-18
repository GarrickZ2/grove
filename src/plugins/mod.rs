//! Plugin runtime support — launching plugin node processes with manifest-
//! derived runtime permissions. See [`runtime`].

pub mod agent_env;
pub mod agents;
pub mod approval;
pub mod backend;
pub mod connect_provider;
pub mod custom_agents;
pub mod events;
pub mod exec;
pub mod host_api;
pub mod lifecycle;
pub mod model_middleware;
pub mod presets;
pub mod prompt_middleware;
pub mod quota_middleware;
pub mod radio_bridge;
pub mod runtime;
pub mod update;
pub mod view;

#[cfg(test)]
mod e2e_tests;

/// Why Agent `id` can't be started when a plugin explains it: the Agent,
/// Custom Agent or preset comes from a plugin that is installed but off
/// (named), or it is a plugin preset whose plugin is gone. `None` when no
/// plugin explains it.
pub fn missing_agent_reason(id: &str) -> Option<String> {
    for plugin in crate::storage::plugins::list().unwrap_or_default() {
        let Some(manifest) = agents::manifest_of(&plugin) else {
            continue;
        };
        let dir = std::path::Path::new(&plugin.local_path);
        let name = presets::declared(&manifest, dir, &plugin.name)
            .into_iter()
            .find(|p| p.id == id)
            .map(|p| p.name)
            .or_else(|| {
                custom_agents::declared(&manifest, dir)
                    .into_iter()
                    .find(|a| a.server.id == id)
                    .map(|a| a.server.name)
            })
            .or_else(|| {
                agents::declared(&manifest, dir)
                    .into_iter()
                    .find(|a| a.id == id)
                    .map(|a| a.name)
            });
        let Some(name) = name else {
            continue;
        };
        let state = match approval::status(&plugin) {
            "active" => return None,
            "changed" => "paused until you review its changes",
            _ => "turned off",
        };
        return Some(format!(
            "{name} comes from the {} plugin, which is {state}. Turn the plugin back on in \
             Settings › Plugins, or pick another Agent.",
            plugin.name
        ));
    }
    presets::is_plugin_preset(id).then(|| {
        format!("{id} is a preset from a plugin that is no longer installed. Pick another Agent.")
    })
}
