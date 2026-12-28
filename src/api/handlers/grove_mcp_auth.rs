//! Signing in to Grove MCP, the standard MCP way (OAuth 2.1 with PKCE and
//! dynamic client registration), plus its Settings endpoints.
//!
//! An app connects to `/mcp`, gets a 401 pointing at the resource metadata,
//! registers itself, and opens `/oauth/authorize` in the user's browser. That
//! page is Grove's own web app behind its usual sign-in: the user approves,
//! the page asks the server for a one-time code (`/api/v1/grove-mcp/oauth/
//! approve`, an ordinary signed-in call) and sends the browser back to the
//! app, which exchanges the code at `/oauth/token` for an access token.

use super::grove_mcp::{streamable_service, Caller};
use crate::storage::grove_mcp as store;
use axum::{
    extract::{Path, Query, Request},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Form, Json, Router,
};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

fn enabled() -> bool {
    crate::storage::config::load_config().mcp.enabled
}

/// The address the caller reached this server at, for the URLs it is told to use.
pub(crate) fn base_url(headers: &HeaderMap) -> String {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.split(',').next().unwrap_or(value).trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    let scheme = header("x-forwarded-proto")
        .or_else(|| std::env::var("GROVE_PROTOCOL").ok())
        .unwrap_or_else(|| "http".into());
    let host = header("x-forwarded-host")
        .or_else(|| header("host"))
        .unwrap_or_else(|| {
            format!(
                "localhost:{}",
                std::env::var("GROVE_PORT").unwrap_or_else(|_| "3001".into())
            )
        });
    format!("{scheme}://{host}")
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|token| !token.is_empty())
}

/// `/mcp`: an approved app's access token (or the local token) or a 401 that
/// tells the app where to sign in.
async fn require_token(mut request: Request, next: Next) -> Response {
    if !enabled() {
        return (StatusCode::NOT_FOUND, "Grove MCP is turned off").into_response();
    }
    let headers = request.headers();
    let caller = match bearer(headers) {
        Some(token) if store::local_token_matches(token) => Some(Caller::Local),
        Some(token) => match store::connection_for_token(token) {
            Ok(Some(connection)) => Some(Caller::Connection {
                id: connection.id,
                name: connection.name,
            }),
            _ => None,
        },
        None => None,
    };
    let Some(caller) = caller else {
        let error = if bearer(headers).is_some() {
            ", error=\"invalid_token\""
        } else {
            ""
        };
        let challenge = format!(
            "Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource\"{error}",
            base_url(headers)
        );
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, challenge)],
            "Sign in to Grove MCP",
        )
            .into_response();
    };
    request.extensions_mut().insert(caller);
    next.run(request).await
}

async fn protected_resource(headers: HeaderMap) -> Json<serde_json::Value> {
    let base = base_url(&headers);
    Json(json!({
        "resource": format!("{base}/mcp"),
        "authorization_servers": [base],
        "bearer_methods_supported": ["header"],
        "resource_name": "Grove",
    }))
}

async fn authorization_server(headers: HeaderMap) -> Json<serde_json::Value> {
    let base = base_url(&headers);
    Json(json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
    }))
}

fn oauth_error(status: StatusCode, error: &str, description: impl Into<String>) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"error": error, "error_description": description.into()})),
    )
        .into_response()
}

#[derive(Deserialize)]
struct Registration {
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    redirect_uris: Vec<String>,
}

async fn register(Json(registration): Json<Registration>) -> Response {
    if !enabled() {
        return oauth_error(
            StatusCode::NOT_FOUND,
            "invalid_request",
            "Grove MCP is turned off",
        );
    }
    match store::register_client(
        registration.client_name.as_deref().unwrap_or_default(),
        &registration.redirect_uris,
    ) {
        Ok(client) => (
            StatusCode::CREATED,
            Json(json!({
                "client_id": client.client_id,
                "client_name": client.name,
                "redirect_uris": client.redirect_uris,
                "token_endpoint_auth_method": "none",
                "grant_types": ["authorization_code"],
                "response_types": ["code"],
            })),
        )
            .into_response(),
        Err(error) => oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
            error.to_string(),
        ),
    }
}

async fn token(Form(form): Form<HashMap<String, String>>) -> Response {
    if !enabled() {
        return oauth_error(
            StatusCode::NOT_FOUND,
            "invalid_request",
            "Grove MCP is turned off",
        );
    }
    let field = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
    if field("grant_type") != "authorization_code" {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "Only authorization_code is supported",
        );
    }
    match store::redeem_code(
        field("code"),
        field("client_id"),
        field("redirect_uri"),
        field("code_verifier"),
    ) {
        Ok(access_token) => (
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({"access_token": access_token, "token_type": "Bearer"})),
        )
            .into_response(),
        Err(_) => oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "The code is invalid, used or expired",
        ),
    }
}

/// Routes outside Grove's own sign-in: `/mcp` checks its token, the OAuth
/// endpoints are public by design. `/oauth/authorize` is the web app's page.
pub fn public_router() -> Router {
    let mcp = streamable_service(true);
    Router::new()
        .route_service("/mcp", mcp.clone())
        .route_service("/mcp/", mcp)
        .route_layer(middleware::from_fn(require_token))
        .route(
            "/.well-known/oauth-protected-resource",
            get(protected_resource),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(protected_resource),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(authorization_server),
        )
        .route("/oauth/register", post(register))
        .route("/oauth/token", post(token))
}

/// `grove mcp serve` on this computer: the loopback listener, with the local
/// token in the path the way the other loopback MCP routes take theirs.
async fn require_local_token(
    Path(params): Path<HashMap<String, String>>,
    mut request: Request,
    next: Next,
) -> Response {
    if !enabled() {
        return (StatusCode::NOT_FOUND, "Grove MCP is turned off").into_response();
    }
    let ok = params
        .get("token")
        .is_some_and(|token| store::local_token_matches(token));
    if !ok {
        return (StatusCode::UNAUTHORIZED, "Wrong Grove MCP token").into_response();
    }
    request.extensions_mut().insert(Caller::Local);
    next.run(request).await
}

pub fn loopback_router() -> Router {
    let mcp = streamable_service(false);
    Router::new()
        .route_service("/grove-mcp/{token}", mcp.clone())
        .route_service("/grove-mcp/{token}/", mcp)
        .route_layer(middleware::from_fn(require_local_token))
}

// ─── Settings and the authorize page (behind Grove's sign-in) ────────────────

/// Where other devices reach this server, when they can. Set at startup.
pub async fn settings() -> Response {
    let connections = match store::connections() {
        Ok(connections) => connections,
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    Json(json!({
        "enabled": enabled(),
        "connections": connections,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct SettingsPatch {
    enabled: bool,
}

pub async fn update_settings(Json(patch): Json<SettingsPatch>) -> Response {
    let saved = crate::storage::config::edit_config().and_then(|mut edit| {
        edit.mcp.enabled = patch.enabled;
        edit.save()
    });
    match saved {
        Ok(_) => settings().await,
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

pub async fn revoke(Path(id): Path<String>) -> Response {
    match store::revoke(&id) {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ClientQuery {
    client_id: String,
    redirect_uri: String,
}

/// What the authorize page shows: the app's name, once its request checks out.
pub async fn authorize_info(Query(query): Query<ClientQuery>) -> Response {
    if !enabled() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "Grove MCP is turned off in Settings"})),
        )
            .into_response();
    }
    match store::client_for_redirect(&query.client_id, &query.redirect_uri) {
        Ok(client) => {
            let machines: Vec<String> = crate::storage::machines::peers()
                .unwrap_or_default()
                .into_iter()
                .map(|peer| peer.profile.name)
                .collect();
            Json(json!({"name": client.name, "machines": machines})).into_response()
        }
        Err(error) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": error.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct Decision {
    client_id: String,
    redirect_uri: String,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    code_challenge: Option<String>,
    #[serde(default)]
    code_challenge_method: Option<String>,
    approve: bool,
}

/// The user's answer on the authorize page: where to send the browser next.
pub async fn decide(Json(decision): Json<Decision>) -> Response {
    let bad = |message: String| {
        (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response()
    };
    if !enabled() {
        return bad("Grove MCP is turned off in Settings".into());
    }
    if let Err(error) = store::client_for_redirect(&decision.client_id, &decision.redirect_uri) {
        return bad(error.to_string());
    }
    let Ok(mut redirect) = url::Url::parse(&decision.redirect_uri) else {
        return bad("Invalid redirect_uri".into());
    };
    {
        let mut query = redirect.query_pairs_mut();
        if decision.approve {
            if decision.code_challenge_method.as_deref() != Some("S256") {
                drop(query);
                return bad("The app must use PKCE (S256)".into());
            }
            match store::issue_code(
                &decision.client_id,
                &decision.redirect_uri,
                decision.code_challenge.as_deref().unwrap_or_default(),
            ) {
                Ok(code) => {
                    query.append_pair("code", &code);
                }
                Err(error) => {
                    drop(query);
                    return bad(error.to_string());
                }
            }
        } else {
            query.append_pair("error", "access_denied");
        }
        if let Some(state) = &decision.state {
            query.append_pair("state", state);
        }
    }
    Json(json!({"redirect": redirect.to_string()})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tower::ServiceExt;

    #[tokio::test]
    async fn mcp_without_a_token_points_at_sign_in() {
        let response = public_router()
            .oneshot(
                axum::http::Request::post("/mcp")
                    .header("host", "grove.test:3001")
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let challenge = response.headers()[header::WWW_AUTHENTICATE]
            .to_str()
            .unwrap();
        assert!(challenge.contains(
            "resource_metadata=\"http://grove.test:3001/.well-known/oauth-protected-resource\""
        ));
    }

    #[tokio::test]
    async fn the_whole_sign_in_reaches_the_tools() {
        let _lock = crate::storage::database::test_lock().lock().await;
        let app = public_router();
        let send = |request: axum::http::Request<axum::body::Body>| {
            let app = app.clone();
            async move { app.oneshot(request).await.unwrap() }
        };
        let body = |response: Response| async move {
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            String::from_utf8(bytes.to_vec()).unwrap()
        };

        let registered = send(
            axum::http::Request::post("/oauth/register")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    json!({"client_name": "Test App", "redirect_uris": ["http://127.0.0.1:9999/cb"]})
                        .to_string(),
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(registered.status(), StatusCode::CREATED);
        let client: serde_json::Value = serde_json::from_str(&body(registered).await).unwrap();
        let client_id = client["client_id"].as_str().unwrap().to_owned();

        use base64::Engine;
        use sha2::Digest;
        let verifier = "v".repeat(64);
        let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(sha2::Sha256::digest(verifier.as_bytes()));
        let decided = decide(Json(Decision {
            client_id: client_id.clone(),
            redirect_uri: "http://127.0.0.1:9999/cb".into(),
            state: Some("xyz".into()),
            code_challenge: Some(challenge),
            code_challenge_method: Some("S256".into()),
            approve: true,
        }))
        .await;
        let redirect: serde_json::Value = serde_json::from_str(&body(decided).await).unwrap();
        let redirect = url::Url::parse(redirect["redirect"].as_str().unwrap()).unwrap();
        let pairs: HashMap<_, _> = redirect.query_pairs().into_owned().collect();
        assert_eq!(pairs["state"], "xyz");

        let form = format!(
            "grant_type=authorization_code&code={}&client_id={client_id}&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&code_verifier={verifier}",
            pairs["code"]
        );
        let issued = send(
            axum::http::Request::post("/oauth/token")
                .header("content-type", "application/x-www-form-urlencoded")
                .body(axum::body::Body::from(form))
                .unwrap(),
        )
        .await;
        assert_eq!(issued.status(), StatusCode::OK);
        let issued: serde_json::Value = serde_json::from_str(&body(issued).await).unwrap();
        let access = issued["access_token"].as_str().unwrap();

        let initialize = json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                       "clientInfo": {"name": "test", "version": "0"}}
        });
        let response = send(
            axum::http::Request::post("/mcp")
                .header("host", "grove.test:3001")
                .header("authorization", format!("Bearer {access}"))
                .header("content-type", "application/json")
                .header("accept", "application/json, text/event-stream")
                .body(axum::body::Body::from(initialize.to_string()))
                .unwrap(),
        )
        .await;
        let status = response.status();
        if status != StatusCode::OK {
            panic!("initialize: {status} {}", body(response).await);
        }
        let session = response
            .headers()
            .get("mcp-session-id")
            .map(|v| v.to_str().unwrap().to_owned());
        assert!(body(response).await.contains("\"grove\""));

        let mut list = axum::http::Request::post("/mcp")
            .header("host", "grove.test:3001")
            .header("authorization", format!("Bearer {access}"))
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-06-18");
        if let Some(session) = &session {
            list = list.header("mcp-session-id", session);
        }
        let initialized = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        let mut note = axum::http::Request::post("/mcp")
            .header("host", "grove.test:3001")
            .header("authorization", format!("Bearer {access}"))
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-06-18");
        if let Some(session) = &session {
            note = note.header("mcp-session-id", session);
        }
        send(
            note.body(axum::body::Body::from(initialized.to_string()))
                .unwrap(),
        )
        .await;
        let tools = send(
            list.body(axum::body::Body::from(
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
                    .to_string(),
            ))
            .unwrap(),
        )
        .await;
        let tools = body(tools).await;
        for name in super::super::grove_mcp::tool_names() {
            assert!(tools.contains(&format!("\"{name}\"")), "{name} missing");
        }
    }
}
