//! Unified Extensions catalog and standalone MCP configuration/install APIs.

use axum::{extract::Query, http::StatusCode, response::IntoResponse, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::api::error::ApiError;
use crate::storage::{extensions, skills};

#[derive(Debug, Deserialize)]
pub struct ExploreQuery {
    pub kind: Option<String>,
    pub search: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ExtensionSummary {
    pub kind: String,
    pub name: String,
    pub description: String,
    pub version: Option<String>,
    pub source: String,
    pub repo_key: String,
    pub repo_path: String,
    pub relative_path: String,
    pub manifest: Value,
    pub install_status: String,
    pub installed_agents: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mcp_connections: Vec<crate::mcp_client::ConnectionSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_plugin_id: Option<String>,
    /// The image a not yet installed plugin ships as its icon. An installed
    /// one serves its own through the plugin asset route.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// The folder a source's files are in on this machine.
fn source_root(source: &skills::SkillSourceDef) -> std::path::PathBuf {
    if source.source_type == "git" {
        skills::repos_dir().join(&source.repo_key)
    } else {
        std::path::PathBuf::from(crate::storage::workspace::expand_tilde(&source.url))
    }
}

/// GET /api/v1/extensions/explore
pub async fn explore(Query(query): Query<ExploreQuery>) -> impl IntoResponse {
    let mut out = Vec::new();
    let installed_skills = skills::load_installed();
    for skill in skills::load_manifest().skills {
        // Legacy plugin:* sources expose a Plugin's contributed skills as if
        // they were standalone packages. In the unified catalog the Plugin is
        // the install/manage boundary, so those children belong in its detail
        // view instead of appearing as duplicate top-level Extensions.
        if skill.source.starts_with("plugin:") {
            continue;
        }
        let installed = installed_skills
            .installed
            .iter()
            .find(|i| i.repo_key == skill.repo_key && i.repo_path == skill.repo_path);
        let mut agents = Vec::new();
        if let Some(installed) = installed {
            agents.extend(installed.global_agents.iter().map(|a| a.agent_id.clone()));
            for project in &installed.project_installs {
                agents.extend(project.agents.iter().map(|a| a.agent_id.clone()));
            }
            agents.sort();
            agents.dedup();
        }
        out.push(ExtensionSummary {
            kind: "skill".into(),
            name: skill.name,
            description: skill.description,
            version: None,
            source: skill.source,
            repo_key: skill.repo_key,
            repo_path: skill.repo_path,
            relative_path: skill.relative_path,
            manifest: Value::Null,
            install_status: if agents.is_empty() {
                "not_installed"
            } else {
                "installed"
            }
            .into(),
            installed_agents: agents,
            mcp_connections: Vec::new(),
            installed_plugin_id: None,
            icon: None,
        });
    }

    let mcp_installs = extensions::list_mcp_installations().unwrap_or_default();
    let display_names = extensions::mcp_display_names().unwrap_or_default();
    let plugins = crate::storage::plugins::list().unwrap_or_default();
    let sources = skills::load_sources();
    for artifact in extensions::list_artifacts().unwrap_or_default() {
        let mut agents = Vec::new();
        let installed_plugin = if artifact.kind == "mcp" {
            agents = mcp_installs
                .iter()
                .filter(|i| i.repo_key == artifact.repo_key && i.repo_path == artifact.repo_path)
                .map(|i| i.agent_id.clone())
                .collect();
            agents.sort();
            agents.dedup();
            None
        } else {
            let source = sources
                .sources
                .iter()
                .find(|s| s.name == artifact.source_name);
            plugins.iter().find(|p| {
                p.name == artifact.name
                    && ((!artifact.repo_path.is_empty()
                        && std::path::Path::new(&p.local_path).ends_with(&artifact.repo_path))
                        || source.is_some_and(|s| {
                            p.git_url.as_deref() == Some(s.url.as_str())
                                && p.subpath.as_deref().unwrap_or("") == artifact.repo_path
                        }))
            })
        };
        let installed = if artifact.kind == "mcp" {
            !agents.is_empty()
        } else {
            installed_plugin.is_some()
        };
        let mcp_connections = if artifact.kind == "mcp" {
            artifact
                .manifest
                .get("remotes")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|remote| remote.get("url").and_then(Value::as_str))
                .filter_map(|url| crate::mcp_client::connection_summary(url).ok())
                .collect()
        } else {
            Vec::new()
        };
        let icon = (artifact.kind == "plugin" && !installed)
            .then(|| {
                let source = sources
                    .sources
                    .iter()
                    .find(|s| s.name == artifact.source_name)?;
                let icon = artifact.manifest.get("icon")?.as_str()?.to_string();
                let dir = source_root(source).join(&artifact.repo_path);
                crate::plugins::agents::resolve_icon(Some(icon), &dir)
            })
            .flatten();
        out.push(ExtensionSummary {
            icon,
            name: if artifact.kind == "mcp" {
                display_names
                    .get(&(artifact.repo_key.clone(), artifact.repo_path.clone()))
                    .cloned()
                    .unwrap_or(artifact.name)
            } else {
                artifact.name
            },
            kind: artifact.kind,
            description: artifact.description,
            version: artifact.version,
            source: artifact.source_name,
            repo_key: artifact.repo_key,
            repo_path: artifact.repo_path,
            relative_path: artifact.relative_path,
            manifest: artifact.manifest,
            install_status: if installed {
                "installed"
            } else {
                "not_installed"
            }
            .into(),
            installed_agents: agents,
            mcp_connections,
            installed_plugin_id: installed_plugin.map(|plugin| plugin.id.clone()),
        });
    }
    // Direct Add/Develop Plugin flows predate unified Sources. Surface those
    // installed/dev plugins as catalog entries too; their existing registry
    // remains authoritative until they are explicitly adopted by a Source.
    for plugin in &plugins {
        if out
            .iter()
            .any(|item| item.kind == "plugin" && item.name == plugin.name)
        {
            continue;
        }
        let manifest =
            std::fs::read_to_string(std::path::Path::new(&plugin.local_path).join("plugin.json"))
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or(Value::Null);
        let description = manifest
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let version = manifest
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or(&plugin.version)
            .to_string();
        out.push(ExtensionSummary {
            kind: "plugin".into(),
            name: plugin.name.clone(),
            description,
            version: Some(version),
            source: format!("plugin:{}", plugin.name),
            repo_key: plugin.id.clone(),
            repo_path: String::new(),
            relative_path: String::new(),
            manifest,
            install_status: "installed".into(),
            installed_agents: Vec::new(),
            mcp_connections: Vec::new(),
            installed_plugin_id: Some(plugin.id.clone()),
            icon: None,
        });
    }

    out.retain(|item| {
        query
            .kind
            .as_ref()
            .is_none_or(|k| k == "all" || k == &item.kind)
            && query
                .source
                .as_ref()
                .is_none_or(|s| s.split(',').any(|x| x == item.source))
            && query.search.as_ref().is_none_or(|search| {
                let q = search.to_lowercase();
                item.name.to_lowercase().contains(&q)
                    || item.description.to_lowercase().contains(&q)
            })
    });
    out.sort_by_key(|a| a.name.to_lowercase());
    Json(out)
}

#[derive(Debug, Deserialize)]
pub struct CreateMcpRequest {
    /// A complete official MCP Registry server.json document.
    pub manifest: Value,
}

/// POST /api/v1/extensions/mcp — create an editable Grove-managed server.json.
pub async fn create_mcp(Json(req): Json<CreateMcpRequest>) -> impl IntoResponse {
    let Some(name) = req
        .manifest
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return ApiError::response(StatusCode::BAD_REQUEST, "server.json requires name");
    };
    let has_runtime = req
        .manifest
        .get("packages")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
        || req
            .manifest
            .get("remotes")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
    if !has_runtime {
        return ApiError::response(
            StatusCode::BAD_REQUEST,
            "server.json requires packages or remotes",
        );
    }

    let id = uuid::Uuid::new_v4().to_string();
    let dir = crate::storage::grove_dir()
        .join("sources")
        .join("managed")
        .join(&id);
    if let Err(error) = std::fs::create_dir_all(&dir).and_then(|_| {
        std::fs::write(
            dir.join("server.json"),
            serde_json::to_vec_pretty(&req.manifest).unwrap_or_default(),
        )
    }) {
        return ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let source_name = format!("{}-{}", name.rsplit('/').next().unwrap_or("mcp"), &id[..8]);
    let url = dir.display().to_string();
    let repo_key = skills::compute_repo_key(&url);
    let mut sources = skills::load_sources();
    sources.sources.push(skills::SkillSourceDef {
        name: source_name.clone(),
        source_type: "local".into(),
        management_mode: "managed".into(),
        url: url.clone(),
        subpath: None,
        repo_key: repo_key.clone(),
        last_synced: None,
        local_head: None,
    });
    if let Err(error) = skills::save_sources(&sources)
        .and_then(|_| crate::operations::skills::sync_source(&source_name).map(|_| ()))
    {
        return ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    (
        StatusCode::CREATED,
        Json(json!({ "ok": true, "source": source_name, "repo_key": repo_key, "repo_path": "" })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct McpDisplayNameRequest {
    pub repo_key: String,
    pub repo_path: String,
    pub display_name: String,
}

/// PUT /api/v1/extensions/mcp/display-name — a local, display-only alias.
pub async fn update_mcp_display_name(Json(req): Json<McpDisplayNameRequest>) -> impl IntoResponse {
    match extensions::get_artifact(&req.repo_key, &req.repo_path, "mcp") {
        Ok(Some(_)) => {}
        Ok(None) => return ApiError::response(StatusCode::NOT_FOUND, "MCP artifact not found"),
        Err(e) => return ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
    match extensions::save_mcp_display_name(&req.repo_key, &req.repo_path, &req.display_name) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(crate::error::GroveError::Config(message)) => {
            ApiError::response(StatusCode::BAD_REQUEST, message)
        }
        Err(e) => ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

#[derive(Debug, Deserialize)]
pub struct InstallMcpRequest {
    pub repo_key: String,
    pub repo_path: String,
    pub scope: String,
    #[serde(default)]
    pub project_path: Option<String>,
    pub agent_ids: Vec<String>,
    #[serde(default)]
    pub runtime: Value,
    #[serde(default)]
    pub values: Value,
}

/// POST /api/v1/extensions/mcp/install
pub async fn install_mcp(Json(req): Json<InstallMcpRequest>) -> impl IntoResponse {
    let artifact = match extensions::get_artifact(&req.repo_key, &req.repo_path, "mcp") {
        Ok(Some(a)) => a,
        Ok(None) => return ApiError::response(StatusCode::NOT_FOUND, "MCP artifact not found"),
        Err(e) => return ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    if req.scope != "global" && req.scope != "project" && req.scope != extensions::BUDDY_SCOPE {
        return ApiError::response(
            StatusCode::BAD_REQUEST,
            "scope must be global, project or buddy",
        );
    }
    let project_path = if req.scope == "project" {
        match req.project_path.as_deref().filter(|p| !p.is_empty()) {
            Some(p) => p,
            None => {
                return ApiError::response(
                    StatusCode::BAD_REQUEST,
                    "project_path is required for project scope",
                )
            }
        }
    } else {
        ""
    };
    for id in &req.agent_ids {
        let known = if req.scope == extensions::BUDDY_SCOPE {
            id.strip_prefix("buddy:").is_some_and(|buddy| {
                crate::storage::buddies::get(&crate::storage::database::connection(), buddy)
                    .ok()
                    .flatten()
                    .is_some()
            })
        } else {
            crate::storage::installed_agents::get(id)
                .ok()
                .flatten()
                .is_some()
        };
        if !known {
            let kind = if req.scope == extensions::BUDDY_SCOPE {
                "Buddy not found"
            } else {
                "ACP Agent is not installed"
            };
            return ApiError::response(StatusCode::BAD_REQUEST, format!("{kind}: {id}"));
        }
    }
    match extensions::save_mcp_installations(
        &req.repo_key,
        &req.repo_path,
        &artifact.source_name,
        &req.scope,
        project_path,
        &req.agent_ids,
        &req.runtime,
        &req.values,
    ) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

pub async fn list_mcp_installed() -> impl IntoResponse {
    match extensions::list_mcp_installations() {
        Ok(items) => Json(items).into_response(),
        Err(e) => ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

#[derive(Debug, Deserialize)]
pub struct InstallPluginRequest {
    pub repo_key: String,
    pub repo_path: String,
}

/// POST /api/v1/extensions/plugin/install
pub async fn install_plugin(Json(req): Json<InstallPluginRequest>) -> impl IntoResponse {
    let artifact = match extensions::get_artifact(&req.repo_key, &req.repo_path, "plugin") {
        Ok(Some(a)) => a,
        Ok(None) => return ApiError::response(StatusCode::NOT_FOUND, "Plugin artifact not found"),
        Err(e) => return ApiError::response(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let sources = skills::load_sources();
    let Some(source) = sources
        .sources
        .iter()
        .find(|s| s.name == artifact.source_name)
    else {
        return ApiError::response(StatusCode::NOT_FOUND, "Plugin source not found");
    };
    let path = source_root(source).join(&artifact.repo_path);
    let result = crate::api::handlers::plugins::install_plugin_from_source(
        &path,
        if source.source_type == "git" {
            "git"
        } else {
            "local"
        },
        (source.source_type == "git").then_some(source.url.as_str()),
        (!artifact.repo_path.is_empty()).then_some(artifact.repo_path.as_str()),
    )
    .await;
    match result {
        Ok(plugin) => Json(json!({ "ok": true, "plugin": plugin })).into_response(),
        Err(error) => error.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct GroveDirGuard;

    impl Drop for GroveDirGuard {
        fn drop(&mut self) {
            crate::storage::set_grove_dir_override(None);
        }
    }

    #[tokio::test]
    async fn a_plugin_shows_its_own_icon_before_it_is_installed() {
        let _lock = crate::storage::database::test_lock().lock().await;
        let temp = tempfile::tempdir().unwrap();
        crate::storage::set_grove_dir_override(Some(temp.path().join("grove")));
        let _guard = GroveDirGuard;
        let folder = temp.path().join("source");
        std::fs::create_dir_all(folder.join("demo/assets")).unwrap();
        std::fs::write(folder.join("demo/assets/icon.png"), b"png").unwrap();
        std::fs::write(folder.join("outside.png"), b"png").unwrap();
        skills::save_sources(&skills::SourcesFile {
            sources: vec![skills::SkillSourceDef {
                name: "local".into(),
                source_type: "local".into(),
                management_mode: "referenced".into(),
                url: folder.display().to_string(),
                subpath: None,
                repo_key: "repo".into(),
                last_synced: None,
                local_head: None,
            }],
        })
        .unwrap();
        for (icon, shown) in [
            ("assets/icon.png", true),
            ("missing.png", false),
            ("../outside.png", false),
        ] {
            let artifact = extensions::ExtensionArtifact {
                repo_key: "repo".into(),
                repo_path: "demo".into(),
                source_name: "local".into(),
                kind: "plugin".into(),
                name: "demo".into(),
                version: None,
                description: String::new(),
                relative_path: "demo".into(),
                manifest: json!({"name": "demo", "icon": icon}),
            };
            extensions::replace_source_artifacts("local", &[artifact]).unwrap();
            let response = explore(Query(ExploreQuery {
                kind: Some("plugin".into()),
                search: None,
                source: None,
            }))
            .await
            .into_response();
            let body = axum::body::to_bytes(response.into_body(), 1 << 20)
                .await
                .unwrap();
            let items: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                items[0]["icon"]
                    .as_str()
                    .is_some_and(|icon| icon.starts_with("data:image/png;base64,")),
                shown,
                "{icon}"
            );
        }
    }

    #[tokio::test]
    async fn renamed_mcp_is_searchable_without_changing_the_manifest() {
        let _lock = crate::storage::database::test_lock().lock().await;
        let temp = tempfile::tempdir().unwrap();
        crate::storage::set_grove_dir_override(Some(temp.path().to_path_buf()));
        let _guard = GroveDirGuard;
        let artifact = extensions::ExtensionArtifact {
            repo_key: "repo".into(),
            repo_path: String::new(),
            source_name: "source".into(),
            kind: "mcp".into(),
            name: "mcp-streamable-http".into(),
            version: None,
            description: String::new(),
            relative_path: "server.json".into(),
            manifest: json!({"name": "mcp-streamable-http", "remotes": []}),
        };
        extensions::replace_source_artifacts("source", &[artifact]).unwrap();
        for (repo_key, name, expected) in [
            ("missing", "TradingView", StatusCode::NOT_FOUND),
            ("repo", "  ", StatusCode::BAD_REQUEST),
            ("repo", "TradingView", StatusCode::OK),
        ] {
            let response = update_mcp_display_name(Json(McpDisplayNameRequest {
                repo_key: repo_key.into(),
                repo_path: String::new(),
                display_name: name.into(),
            }))
            .await
            .into_response();
            assert_eq!(response.status(), expected);
        }
        let response = explore(Query(ExploreQuery {
            kind: Some("mcp".into()),
            search: Some("tradingview".into()),
            source: None,
        }))
        .await
        .into_response();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let items: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(items.as_array().unwrap().len(), 1);
        assert_eq!(items[0]["name"], "TradingView");
        assert_eq!(items[0]["manifest"]["name"], "mcp-streamable-http");
        assert_eq!(items[0]["repo_key"], "repo");
    }
}
