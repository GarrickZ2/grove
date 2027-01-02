//! Grove Apps for the user: the list, one App's details, and what its window
//! needs to run it.

use super::shares::resolve_address;
use crate::api::auth::ServerAuth;
use crate::api::error::ApiError;
use crate::apps::{self, share, store};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

type ApiResult<T> = Result<T, (StatusCode, Json<ApiError>)>;

const CHANGELOG_MAX: usize = 64 << 10;

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> ApiResult<T> {
    apps::tools::blocking(work)
        .await
        .map_err(ApiError::bad_request)
}

async fn find(id: &str) -> ApiResult<store::App> {
    let id = id.to_string();
    blocking(move || store::get(&id))
        .await?
        .ok_or_else(|| ApiError::not_found("This app no longer exists"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastSession {
    project_id: String,
    task_id: String,
    chat_id: String,
    title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppView {
    #[serde(flatten)]
    app: store::App,
    #[serde(flatten)]
    status: apps::Status,
    /// Its folder on the computer Grove runs on.
    path: String,
    /// The Session that last changed it, while it is there.
    last_session: Option<LastSession>,
    changelog: Option<String>,
    /// Its own icon, as a `data:` address.
    icon: Option<String>,
}

fn view(app: store::App) -> AppView {
    let last_session = crate::storage::tasks::find_chat_session(&app.last.id)
        .ok()
        .flatten()
        .map(|(project_id, task_id, chat)| LastSession {
            project_id,
            task_id,
            chat_id: chat.id,
            title: chat.title,
        });
    let changelog = std::fs::read_to_string(apps::current_dir(&app.id).join("CHANGELOG.md"))
        .ok()
        .filter(|text| !text.trim().is_empty())
        .map(|text| text.chars().take(CHANGELOG_MAX).collect());
    AppView {
        status: apps::status(&app.id),
        icon: apps::icon(&app.id),
        path: apps::dir(&app.id).display().to_string(),
        last_session,
        changelog,
        app,
    }
}

/// GET /api/v1/apps
pub async fn list() -> ApiResult<Json<Vec<AppView>>> {
    blocking(|| Ok(store::list()?.into_iter().map(view).collect()))
        .await
        .map(Json)
}

/// GET /api/v1/apps/{id}
pub async fn get(Path(id): Path<String>) -> ApiResult<Json<AppView>> {
    let app = find(&id).await?;
    blocking(move || Ok(view(app))).await.map(Json)
}

/// DELETE /api/v1/apps/{id}: the code, the data and the files.
pub async fn delete(Path(id): Path<String>) -> ApiResult<StatusCode> {
    find(&id).await?;
    blocking(move || apps::delete(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct AccessRequest {
    items: Vec<store::Answer>,
    allow: bool,
    group: Option<store::Group>,
}

/// POST /api/v1/apps/{id}/access: the user's answer to what an App asks for.
pub async fn decide_access(
    Path(id): Path<String>,
    Json(request): Json<AccessRequest>,
) -> ApiResult<Json<AppView>> {
    let app = find(&id).await?;
    blocking(move || {
        store::decide_access(&id, &request.items, request.allow, request.group)?;
        Ok(view(app))
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct ReleaseRequest {
    /// The version the user looked at.
    version: String,
    roles: Vec<String>,
    /// What the user had in it before and shows them.
    #[serde(default)]
    reveal: apps::Reveal,
}

/// POST /api/v1/apps/{id}/release: the user lets people with these roles use
/// what the App is now.
pub async fn release(
    Path(id): Path<String>,
    Json(request): Json<ReleaseRequest>,
) -> ApiResult<Json<AppView>> {
    let app = find(&id).await?;
    blocking(move || {
        apps::release(&id, &request.version, &request.roles, &request.reveal)?;
        Ok(view(app))
    })
    .await
    .map(Json)
}

/// DELETE /api/v1/apps/{id}/release/request: not now.
pub async fn decline_release(Path(id): Path<String>) -> ApiResult<StatusCode> {
    find(&id).await?;
    blocking(move || share::decline(&id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/v1/apps/{id}/stop: only the user can use it again.
pub async fn stop_sharing(Path(id): Path<String>) -> ApiResult<Json<AppView>> {
    let app = find(&id).await?;
    blocking(move || {
        share::stop(&id)?;
        Ok(view(app))
    })
    .await
    .map(Json)
}

/// GET /api/v1/apps/{id}/code: the backend functions, to look at before a release.
pub async fn code(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    find(&id).await?;
    blocking(move || {
        let file = apps::current_dir(&id).join("server/index.js");
        Ok(Json(
            json!({ "server": std::fs::read_to_string(file).unwrap_or_default() }),
        ))
    })
    .await
}

/// Where links lead: the address this window was told to use, else this
/// computer as the window reaches it, on the port visitors have.
fn link_address(headers: &HeaderMap, chosen: Option<&str>) -> (String, &'static str) {
    let (address, source) = resolve_address(headers, chosen);
    if source == "custom" {
        return (address, source);
    }
    let host = url::Url::parse(&address).ok();
    let host = host.as_ref().and_then(|url| url.host_str());
    let host = match host {
        // Nobody else gets anywhere with "localhost".
        None | Some("localhost" | "127.0.0.1" | "[::1]") => {
            crate::api::get_lan_ip().unwrap_or_else(|| "localhost".into())
        }
        Some(host) => host.to_string(),
    };
    (
        format!("http://{host}:{}", apps::visitors::port()),
        "computer",
    )
}

fn links_view(id: &str, headers: &HeaderMap, address: Option<&str>) -> Result<Value, String> {
    let (address, source) = link_address(headers, address);
    let everyone = share::visitors(id)?;
    let links: Vec<Value> = share::links(id)?
        .into_iter()
        .map(|link| {
            let mut value = json!(link);
            value["url"] = json!(format!("{address}/a/{}", link.token));
            value["state"] = json!(link.state());
            let visitors = everyone.iter().filter(|v| v.token == link.token);
            value["visitors"] = json!(visitors.collect::<Vec<_>>());
            value
        })
        .collect();
    Ok(json!({
        "address": address,
        "addressSource": source,
        "problem": apps::visitors::problem(),
        "links": links,
    }))
}

#[derive(Deserialize)]
pub struct AddressQuery {
    /// The address this window was told links should use.
    address: Option<String>,
}

/// GET /api/v1/apps/{id}/links
pub async fn links(
    Path(id): Path<String>,
    Query(query): Query<AddressQuery>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    find(&id).await?;
    blocking(move || links_view(&id, &headers, query.address.as_deref()))
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRequest {
    role: String,
    expires_in_days: Option<u32>,
    max_people: Option<u32>,
    address: Option<String>,
}

/// POST /api/v1/apps/{id}/links
pub async fn create_link(
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(request): Json<LinkRequest>,
) -> ApiResult<Json<Value>> {
    find(&id).await?;
    blocking(move || {
        let link = share::create_link(
            &id,
            &request.role,
            request.expires_in_days,
            request.max_people,
        )?;
        let (address, _) = link_address(&headers, request.address.as_deref());
        Ok(Json(
            json!({ "url": format!("{address}/a/{}", link.token) }),
        ))
    })
    .await
}

/// POST /api/v1/apps/{id}/links/{token}/stop
pub async fn stop_link(Path((id, token)): Path<(String, String)>) -> ApiResult<StatusCode> {
    blocking(move || share::stop_link(&id, &token)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/v1/apps/{id}/links/{token}
pub async fn delete_link(Path((id, token)): Path<(String, String)>) -> ApiResult<StatusCode> {
    blocking(move || share::delete_link(&id, &token)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct RoleRequest {
    role: String,
}

/// PUT /api/v1/apps/{id}/visitors/{visitor}
pub async fn set_visitor_role(
    Path((id, visitor)): Path<(String, String)>,
    Json(request): Json<RoleRequest>,
) -> ApiResult<StatusCode> {
    blocking(move || share::set_role(&id, &visitor, &request.role)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/v1/apps/{id}/visitors/{visitor}
pub async fn remove_visitor(Path((id, visitor)): Path<(String, String)>) -> ApiResult<StatusCode> {
    blocking(move || share::remove_visitor(&id, &visitor)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct CallRequest {
    name: String,
    #[serde(default)]
    args: Value,
}

/// POST /api/v1/apps/{id}/call: `app.call` from the App's page. What the
/// function throws is a 422 with its message.
pub async fn call(Path(id): Path<String>, Json(request): Json<CallRequest>) -> Response {
    if let Err(error) = find(&id).await {
        return error.into_response();
    }
    let result =
        apps::tools::blocking(move || apps::call(&id, &request.name, &request.args, "page")).await;
    match result {
        Ok(result) => Json(json!({ "result": result })).into_response(),
        Err(error) => {
            ApiError::with_status(StatusCode::UNPROCESSABLE_ENTITY, error).into_response()
        }
    }
}

/// GET /api/v1/apps/events: which App changed, and how.
pub async fn events() -> Response {
    use axum::response::sse::{Event, KeepAlive, Sse};
    use tokio::sync::broadcast::error::RecvError;
    let stream = futures::stream::unfold(apps::subscribe(), |mut events| async move {
        let event = match events.recv().await {
            Ok(event) => Event::default().data(json!(event).to_string()),
            // Some were missed: the client reads everything again.
            Err(RecvError::Lagged(_)) => Event::default().event("reset").data("{}"),
            Err(RecvError::Closed) => return None,
        };
        Some((Ok::<_, std::convert::Infallible>(event), events))
    });
    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response()
}

/// The scope of an App's asset token; plugin ids never contain a colon.
fn token_scope(id: &str, base: &str) -> String {
    format!("app:{id}:{base}")
}

/// POST /api/v1/apps/{id}/session: a token for the page's own files, which a
/// sandboxed frame can't sign requests for.
pub async fn create_session(
    State(auth): State<Arc<ServerAuth>>,
    axum::Extension(identity): axum::Extension<crate::api::device_auth::RequestAuth>,
    Path(id): Path<String>,
    Json(body): Json<SessionRequest>,
) -> ApiResult<Json<Value>> {
    find(&id).await?;
    let base = page_base(&body.base).ok_or_else(|| ApiError::bad_request("Not a Grove address"))?;
    let scope = token_scope(&id, &base);
    let token = identity
        .id()
        .map(|device| auth.plugin_device_asset_token(&scope, device))
        .unwrap_or_else(|| auth.plugin_asset_token(&scope));
    Ok(Json(json!({
        "files": format!("{base}{}", files_path(&token, &id, &base)),
    })))
}

#[derive(Deserialize)]
pub struct SessionRequest {
    /// Where the window reaches this Grove. Proxies and paired machines give
    /// it an address the server does not see.
    base: String,
}

/// `base` as it may stand in a policy: an http(s) address and nothing else.
pub(crate) fn page_base(base: &str) -> Option<String> {
    let url = url::Url::parse(base).ok()?;
    let plain = url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && !url.as_str().contains([';', ',', '*', '\'', '"']);
    (matches!(url.scheme(), "http" | "https") && plain)
        .then(|| url.as_str().trim_end_matches('/').to_string())
}

fn files_path(token: &str, id: &str, base: &str) -> String {
    format!("/api/v1/app-assets/{token}/{id}/{}/", hex::encode(base))
}

/// The page may load its own files and nothing else. It reaches Grove only
/// through messages to the window around it.
///
/// Its files are named by their full address: the sandbox gives the page an
/// opaque origin, which WebKit never matches with `'self'`.
pub(crate) fn page_policy(files: &str) -> String {
    format!(
        "sandbox allow-scripts allow-forms allow-downloads allow-same-site-none-cookies; \
         default-src {files} 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src data: blob:; \
         frame-src data: blob:; object-src 'none'; form-action 'none'; base-uri 'none'; \
         frame-ancestors 'self'"
    )
}

/// GET /api/v1/app-assets/{token}/{id}/{base}/{*path}
///
/// The token covers `base`, so a page can't ask for a policy that lets it load
/// from somewhere else.
pub async fn serve_asset(
    State(auth): State<Arc<ServerAuth>>,
    Path((token, id, base, asset)): Path<(String, String, String, String)>,
) -> ApiResult<Response> {
    let base = hex::decode(&base)
        .ok()
        .and_then(|base| String::from_utf8(base).ok())
        .filter(|base| {
            apps::is_id(&id) && auth.verify_plugin_asset_token(&token_scope(&id, base), &token)
        })
        .ok_or_else(|| ApiError::with_status(StatusCode::UNAUTHORIZED, "app session required"))?;
    let mut response = if asset == "__grove/app.js" {
        respond("text/javascript; charset=utf-8", apps::CLIENT_JS.into())
    } else {
        let app = id.clone();
        blocking(move || Ok(read_asset(&apps::current_dir(&app), &asset)))
            .await?
            .ok_or_else(|| ApiError::not_found("No such file in this app"))?
    };
    let policy = page_policy(&format!("{base}{}", files_path(&token, &id, &base)));
    let policy =
        HeaderValue::from_str(&policy).map_err(|_| ApiError::bad_request("Not a Grove address"))?;
    response
        .headers_mut()
        .insert(header::CONTENT_SECURITY_POLICY, policy);
    Ok(response)
}

/// A file of the page of the version in `version`.
pub(crate) fn read_asset(version: &std::path::Path, asset: &str) -> Option<Response> {
    use crate::platform::CanonicalPath;
    let base = version.join("web").canonical().ok()?;
    let file = base.join(asset).canonical().ok()?;
    if !file.starts_with(&base) || !file.is_file() {
        return None;
    }
    let bytes = std::fs::read(&file).ok()?;
    let mime = mime_guess::from_path(&file).first_or_octet_stream();
    let mime = mime.essence_str();
    if mime == "text/html" {
        let depth = file.strip_prefix(&base).ok()?.components().count() - 1;
        let html = with_client(&String::from_utf8_lossy(&bytes), depth);
        return Some(respond("text/html; charset=utf-8", html.into_bytes()));
    }
    let text = mime.starts_with("text/") || mime.ends_with("javascript") || mime.ends_with("json");
    let kind = if text {
        format!("{mime}; charset=utf-8")
    } else {
        mime.to_string()
    };
    Some(respond(&kind, bytes))
}

pub(crate) fn respond(kind: &str, bytes: Vec<u8>) -> Response {
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    if let Ok(kind) = HeaderValue::from_str(kind) {
        headers.insert(header::CONTENT_TYPE, kind);
    }
    for (name, value) in [
        (header::CACHE_CONTROL, "no-store"),
        // The frame's origin is opaque, so even its own modules and fonts are
        // cross-origin. Holding the token is what allows reading them. Its
        // name is "null"; with cookies, "*" would not do.
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "null"),
        (header::ACCESS_CONTROL_ALLOW_CREDENTIALS, "true"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

/// What a page loads as another origin comes without cookies unless it asks for
/// them. A sign-in page in front of Grove, such as Cloudflare Access, then
/// answers instead, and the App stays blank. This covers what scripts add.
const WITH_COOKIES: &str = r#"<script>for(const T of[HTMLScriptElement,HTMLLinkElement]){const p=Object.getOwnPropertyDescriptor(T.prototype,"crossOrigin");Object.defineProperty(T.prototype,"crossOrigin",{...p,set(v){p.set.call(this,v===null?v:"use-credentials")}})}</script>"#;

/// The same for the `<script type="module">` and `<link crossorigin>` tags
/// written in the page. Modules hand it on to what they import.
fn with_cookies(html: &str) -> String {
    static TAG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?is)<!--.*?-->|<(script|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>"#).unwrap()
    });
    static CROSS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\scrossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?"#).unwrap()
    });
    static MODULE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)\stype\s*=\s*["']?module\b"#).unwrap());
    TAG.replace_all(html, |found: &regex::Captures| {
        let tag = &found[0];
        let Some(name) = found.get(1) else {
            return tag.to_string();
        };
        if !CROSS.is_match(tag) && !MODULE.is_match(tag) {
            return tag.to_string();
        }
        let rest = CROSS.replace_all(&tag[1 + name.len()..], "");
        format!(r#"<{} crossorigin="use-credentials"{rest}"#, name.as_str())
    })
    .into_owned()
}

/// Make `import … from "grove-app"` work: an import map ahead of any script.
fn with_client(html: &str, depth: usize) -> String {
    let html = &with_cookies(html);
    let up = if depth == 0 {
        "./".to_string()
    } else {
        "../".repeat(depth)
    };
    let map = format!(
        r#"<script type="importmap">{{"imports":{{"grove-app":"{up}__grove/app.js"}}}}</script>{WITH_COOKIES}<script>{}</script>"#,
        include_str!("../../apps/assets/recording.js")
    );
    // ASCII lowercase keeps byte positions.
    let lower = html.to_ascii_lowercase();
    let tag_end = |tag: &str| {
        lower.match_indices(tag).find_map(|(at, _)| {
            let after = lower[at + tag.len()..].chars().next()?;
            (after == '>' || after.is_whitespace())
                .then(|| lower[at..].find('>').map(|end| at + end + 1))?
        })
    };
    let at = tag_end("<head")
        .or_else(|| tag_end("<html"))
        .or_else(|| tag_end("<!doctype"))
        .unwrap_or(0);
    format!("{}{map}{}", &html[..at], &html[at..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_asks_for_its_own_files_with_cookies() {
        for (from, to) in [
            (
                r#"<script type="module" src="./a.js"></script>"#,
                r#"<script crossorigin="use-credentials" type="module" src="./a.js"></script>"#,
            ),
            (
                r#"<SCRIPT src=a.js crossorigin="anonymous" type=module>"#,
                r#"<SCRIPT crossorigin="use-credentials" src=a.js type=module>"#,
            ),
            (
                r#"<link rel="stylesheet" crossorigin href="a>b.css">"#,
                r#"<link crossorigin="use-credentials" rel="stylesheet" href="a>b.css">"#,
            ),
        ] {
            assert_eq!(with_cookies(from), to);
        }
        for same in [
            r#"<link rel="stylesheet" href="a.css">"#,
            "<script>if (a < b) x = '<b>'</script>",
            r#"<!-- <script type="module"> -->"#,
        ] {
            assert_eq!(with_cookies(same), same);
        }
    }

    #[test]
    fn the_client_is_mapped_before_the_page_can_load_anything() {
        let page = with_client("<!DOCTYPE html><html><HEAD lang=x><title>é</title>", 0);
        assert!(page.starts_with("<!DOCTYPE html><html><HEAD lang=x><script type=\"importmap\">"));
        assert!(page.contains("\"./__grove/app.js\"") && page.ends_with("<title>é</title>"));
        assert!(with_client("<!doctype html><header>x</header>", 0)
            .starts_with("<!doctype html><script"));
        assert!(with_client("hi", 2).contains("\"../../__grove/app.js\""));
    }

    #[test]
    fn a_policy_names_only_grove() {
        assert_eq!(
            page_base("http://localhost:3001/").as_deref(),
            Some("http://localhost:3001")
        );
        assert_eq!(
            page_base("https://box.example/api/v1/machines/m/via").as_deref(),
            Some("https://box.example/api/v1/machines/m/via")
        );
        for bad in [
            "",
            "/relative",
            "data:text/html,x",
            "https://a.example/;script-src",
            "https://a.example/, https://b.example",
            "https://a.example/?q",
            "https://*.example",
        ] {
            assert_eq!(page_base(bad), None, "{bad}");
        }
    }
}
