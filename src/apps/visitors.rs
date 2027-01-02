//! The way in for people an App is shared with: a port of its own that serves
//! nothing but Apps. There is no Grove API behind it, so a link can't lead
//! into Grove, and it is open only while some link works.

use super::share::{self, Refused, Visitor};
use super::{Change, Event};
use crate::api::handlers::{apps as pages, shares::my_name};
use axum::body::{to_bytes, Body};
use axum::extract::{Path, Request};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

const PORT: u16 = 3110;
/// Reading. What changes something or uses the network has less in `host`.
const CALLS_PER_MINUTE: u32 = 600;
pub(super) const SLOW: &str = "Too many requests. Wait a minute and try again.";
const JOINS_PER_MINUTE: u32 = 30;
const ARGS_MAX: usize = 16 << 20;
/// Calls and open pages at once, over all Apps: visitors must not be able to
/// take the whole computer.
static CALLS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(8));
static STREAMS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(500)));

static SHELL: LazyLock<String> = LazyLock::new(|| {
    include_str!("assets/visitor.html").replace(
        "/* microphone */",
        &include_str!("assets/microphone.js").replace("export ", ""),
    )
});

pub fn port() -> u16 {
    std::env::var("GROVE_APPS_PORT")
        .ok()
        .and_then(|port| port.parse().ok())
        .unwrap_or(PORT)
}

/// Why visitors can't get in just now, for the user.
static PROBLEM: Mutex<Option<String>> = Mutex::new(None);

pub fn problem() -> Option<String> {
    PROBLEM.lock().unwrap().clone()
}

/// Pages still open learn that sharing ended before the port closes.
const GOODBYE: Duration = Duration::from_secs(20);

/// Open the port while there is a link that works, and close it after.
pub fn start() {
    tokio::spawn(async {
        let mut events = super::subscribe();
        let mut server: Option<tokio::task::JoinHandle<()>> = None;
        let mut wanted_at = Instant::now();
        loop {
            let wanted = share::supported().is_ok()
                && tokio::task::spawn_blocking(share::any_open)
                    .await
                    .unwrap_or(false);
            if wanted {
                wanted_at = Instant::now();
            }
            match (wanted, server.as_ref().is_some_and(|s| !s.is_finished())) {
                (true, false) => server = open().await,
                (false, true) if wanted_at.elapsed() >= GOODBYE => {
                    if let Some(server) = server.take() {
                        server.abort();
                    }
                }
                _ => {}
            }
            if !wanted {
                *PROBLEM.lock().unwrap() = None;
            }
            // Links also run out by themselves, and another Grove may close.
            let _ = tokio::time::timeout(Duration::from_secs(10), async {
                while !matches!(
                    events.recv().await,
                    Ok(Event {
                        change: Change::Release | Change::Deleted,
                        ..
                    }) | Err(_)
                ) {}
            })
            .await;
        }
    });
}

async fn open() -> Option<tokio::task::JoinHandle<()>> {
    let port = port();
    match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => {
            *PROBLEM.lock().unwrap() = None;
            Some(tokio::spawn(async move {
                let _ = axum::serve(listener, router()).await;
            }))
        }
        Err(error) => {
            // Another Grove on the same folder serves the same links.
            let twin = other_grove(port).await;
            *PROBLEM.lock().unwrap() = (!twin)
                .then(|| format!("People can’t open links: port {port} is in use ({error})."));
            None
        }
    }
}

/// Which Grove folder this is, without saying where.
fn folder_mark() -> String {
    hex::encode(Sha256::digest(super::root().to_string_lossy().as_bytes()))
}

async fn other_grove(port: u16) -> bool {
    let request = reqwest::Client::new()
        .get(format!("http://127.0.0.1:{port}/grove-apps"))
        .timeout(Duration::from_secs(2));
    match request.send().await {
        Ok(response) => response
            .text()
            .await
            .is_ok_and(|text| text == folder_mark()),
        Err(_) => false,
    }
}

pub fn router() -> Router {
    Router::new()
        .route("/grove-apps", get(|| async { folder_mark() }))
        .route("/a/{token}", get(shell))
        .route("/a/{token}/info", get(info))
        .route("/a/{token}/join", post(join))
        .route("/a/{token}/open", post(open_page))
        .route("/a/{token}/call", post(call))
        .route("/a/{token}/events", get(events))
        .route(
            "/a/{token}/files/{visitor}/{base}/{pass}/{*path}",
            get(file),
        )
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(axum::middleware::from_fn(
            super::sign_in::files_with_cookies,
        ))
}

fn refuse(code: Refused) -> Response {
    let status = match code {
        "not_found" => StatusCode::NOT_FOUND,
        "name_required" => StatusCode::UNAUTHORIZED,
        "removed" => StatusCode::FORBIDDEN,
        "internal" => StatusCode::INTERNAL_SERVER_ERROR,
        "invalid" => StatusCode::BAD_REQUEST,
        "busy" => StatusCode::TOO_MANY_REQUESTS,
        _ => StatusCode::GONE,
    };
    let owner = if code == "not_found" {
        String::new()
    } else {
        my_name()
    };
    answer(status, json!({ "code": code, "owner": owner }))
}

fn answer(status: StatusCode, body: Value) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

/// Storage blocks; a failure there is nothing a visitor should read about.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Refused> + Send + 'static,
) -> Result<T, Refused> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or(Err("internal"))
}

/// So many of one thing in each minute.
pub(super) fn within(key: String, max: u32) -> bool {
    static SEEN: LazyLock<Mutex<HashMap<String, (Instant, u32)>>> = LazyLock::new(Default::default);
    let mut seen = SEEN.lock().unwrap();
    let minute = Duration::from_secs(60);
    if seen.len() > 10_000 {
        seen.retain(|_, (since, _)| since.elapsed() < minute);
    }
    let entry = seen.entry(key).or_insert((Instant::now(), 0));
    if entry.0.elapsed() >= minute {
        *entry = (Instant::now(), 0);
    }
    entry.1 += 1;
    entry.1 <= max
}

/// The page around the App. It holds the visitor's key; the App's own page is
/// a sandboxed frame in it that can't reach the key, and can't be led to
/// another site either.
async fn shell() -> Response {
    static POLICY: LazyLock<String> = LazyLock::new(|| {
        let between = |open: &str, close: &str| {
            let start = SHELL.find(open).map_or(0, |at| at + open.len());
            let end = SHELL[start..].find(close).map_or(start, |at| start + at);
            use base64::Engine;
            base64::engine::general_purpose::STANDARD
                .encode(Sha256::digest(&SHELL.as_bytes()[start..end]))
        };
        format!(
            "default-src 'none'; script-src 'sha256-{}'; style-src 'sha256-{}'; connect-src 'self'; \
             img-src data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            between("<script>", "</script>"),
            between("<style>", "</style>")
        )
    });
    let mut response = pages::respond("text/html; charset=utf-8", SHELL.as_bytes().to_vec());
    let headers = response.headers_mut();
    headers.remove(header::ACCESS_CONTROL_ALLOW_ORIGIN);
    if let Ok(policy) = HeaderValue::from_str(&POLICY) {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    response
}

fn credential(headers: &HeaderMap) -> String {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("")
        .to_string()
}

async fn authenticate(token: &str, headers: &HeaderMap) -> Result<(share::Link, Visitor), Refused> {
    let (token, credential) = (token.to_string(), credential(headers));
    blocking(move || share::authenticate(&token, &credential)).await
}

/// What the link is, before anyone gives a name.
async fn info(Path(token): Path<String>, headers: HeaderMap) -> Response {
    let credential = credential(&headers);
    let found = blocking(move || {
        let link = share::find(&token)?;
        let app = super::store::get(&link.app)
            .map_err(|_| "internal")?
            .ok_or("not_found")?;
        let you = match share::authenticate(&token, &credential) {
            Ok((_, visitor)) => Some(visitor.name),
            Err("removed") => return Err("removed"),
            Err(_) => None,
        };
        if you.is_none() && link.state() == share::LinkState::Exhausted {
            return Err("exhausted");
        }
        let icon = super::released_icon(&link.app);
        Ok(json!({ "app": app.name, "description": app.description, "icon": icon, "you": you }))
    })
    .await;
    match found {
        Ok(mut info) => {
            info["owner"] = json!(my_name());
            answer(StatusCode::OK, info)
        }
        Err(code) => refuse(code),
    }
}

async fn join(Path(token): Path<String>, request: Request) -> Response {
    if !within(format!("join:{token}"), JOINS_PER_MINUTE) {
        return refuse("busy");
    }
    let Some(body) = body(request, 4 << 10).await else {
        return refuse("invalid");
    };
    let joined = tokio::task::spawn_blocking(move || {
        let link = share::find(&token).map_err(|code| (code, String::new()))?;
        share::join(&link, body["name"].as_str().unwrap_or(""))
    })
    .await
    .unwrap_or(Err(("internal", String::new())));
    match joined {
        Ok(credential) => answer(StatusCode::OK, json!({ "credential": credential })),
        Err(("invalid", why)) => answer(
            StatusCode::BAD_REQUEST,
            json!({ "code": "invalid", "error": why }),
        ),
        Err((code, _)) => refuse(code),
    }
}

async fn body(request: Request, max: usize) -> Option<Value> {
    let bytes = to_bytes(request.into_body(), max).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// What signs the addresses of files; frames can't send the visitor's key.
static KEY: LazyLock<[u8; 32]> = LazyLock::new(|| {
    let mut key = [0; 32];
    getrandom::getrandom(&mut key).expect("system randomness");
    key
});

fn pass(token: &str, visitor: &str, base: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(&*KEY).expect("HMAC takes any key");
    mac.update(json!([token, visitor, base]).to_string().as_bytes());
    mac
}

fn files_path(token: &str, visitor: &str, base: &str) -> String {
    let pass = hex::encode(pass(token, visitor, base).finalize().into_bytes());
    let base = hex::encode(base);
    format!("/a/{token}/files/{visitor}/{base}/{pass}/")
}

/// Where the App's page is, for this visitor.
async fn open_page(Path(token): Path<String>, request: Request) -> Response {
    let (link, visitor) = match authenticate(&token, request.headers()).await {
        Ok(found) => found,
        Err(code) => return refuse(code),
    };
    let Some(body) = body(request, 4 << 10).await else {
        return refuse("invalid");
    };
    let Some(base) = pages::page_base(body["base"].as_str().unwrap_or("")) else {
        return refuse("invalid");
    };
    let (app, id) = (link.app.clone(), visitor.id.clone());
    let version = blocking(move || {
        share::seen(&id);
        super::released(&app)
            .map(|(version, _)| {
                let digest = super::short(&version.digest).to_string();
                (digest, version.manifest.access.microphone)
            })
            .map_err(|_| "internal")
    })
    .await;
    match version {
        Ok((version, microphone)) => answer(
            StatusCode::OK,
            json!({
                "version": version,
                "microphone": microphone,
                "files": format!("{base}{}", files_path(&token, &visitor.id, &base)),
            }),
        ),
        Err(code) => refuse(code),
    }
}

async fn file(
    Path((token, visitor, base, given, path)): Path<(String, String, String, String, String)>,
) -> Response {
    let base = hex::decode(base)
        .ok()
        .and_then(|base| String::from_utf8(base).ok());
    let given = hex::decode(given).unwrap_or_default();
    let Some(base) = base.filter(|base| pass(&token, &visitor, base).verify_slice(&given).is_ok())
    else {
        return refuse("name_required");
    };
    let policy = pages::page_policy(&format!("{base}{}", files_path(&token, &visitor, &base)));
    let found = blocking(move || {
        let (link, _) = share::member(&token, &visitor)?;
        if path == "__grove/app.js" {
            let script = super::CLIENT_JS.into();
            return Ok(pages::respond("text/javascript; charset=utf-8", script));
        }
        pages::read_asset(&super::release_dir(&link.app), &path).ok_or("not_found")
    })
    .await;
    match (found, HeaderValue::from_str(&policy)) {
        (Ok(mut response), Ok(policy)) => {
            let headers = response.headers_mut();
            headers.insert(header::CONTENT_SECURITY_POLICY, policy);
            response
        }
        (Err(code), _) => refuse(code),
        _ => refuse("invalid"),
    }
}

async fn call(Path(token): Path<String>, request: Request) -> Response {
    // Before the arguments are read, which can be large.
    let (link, visitor) = match authenticate(&token, request.headers()).await {
        Ok(found) => found,
        Err(code) => return refuse(code),
    };
    let failed = |status, error: &str| answer(status, json!({ "error": error }));
    if !within(format!("call:{}", visitor.id), CALLS_PER_MINUTE) {
        return failed(StatusCode::TOO_MANY_REQUESTS, SLOW);
    }
    let busy = "This app is busy. Try again in a moment.";
    let Ok(Ok(_place)) = tokio::time::timeout(Duration::from_secs(10), CALLS.acquire()).await
    else {
        return failed(StatusCode::SERVICE_UNAVAILABLE, busy);
    };
    let read = tokio::time::timeout(Duration::from_secs(20), body(request, ARGS_MAX)).await;
    let Ok(Some(body)) = read else {
        return failed(StatusCode::BAD_REQUEST, "That could not be read");
    };
    let result = tokio::task::spawn_blocking(move || {
        let name = body["name"].as_str().unwrap_or("");
        super::call_visitor(&link.app, &visitor, name, &body["args"])
    })
    .await;
    match result {
        Ok(Ok(result)) => answer(StatusCode::OK, json!({ "result": result })),
        Ok(Err(error)) if error == SLOW => failed(StatusCode::TOO_MANY_REQUESTS, SLOW),
        Ok(Err(error)) => failed(StatusCode::UNPROCESSABLE_ENTITY, &error),
        Err(_) => failed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Something went wrong in this app",
        ),
    }
}

/// `data` when the App's data changed, `code` when there is a new release,
/// and the end of the stream when this person may no longer use it.
async fn events(Path(token): Path<String>, headers: HeaderMap) -> Response {
    let (link, _) = match authenticate(&token, &headers).await {
        Ok(found) => found,
        Err(code) => return refuse(code),
    };
    let Ok(place) = STREAMS.clone().try_acquire_owned() else {
        return refuse("busy");
    };
    struct Watch {
        events: tokio::sync::broadcast::Receiver<Event>,
        check: tokio::time::Interval,
        token: String,
        headers: HeaderMap,
        app: String,
        released: Option<String>,
        _place: tokio::sync::OwnedSemaphorePermit,
    }
    let released = |app: &str| share::release(app).ok().flatten().map(|r| r.released_at);
    let mut check = tokio::time::interval(Duration::from_secs(15));
    check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let watch = Watch {
        events: super::subscribe(),
        check,
        token,
        headers,
        released: released(&link.app),
        app: link.app,
        _place: place,
    };
    let stream = futures::stream::unfold(watch, move |mut watch| async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            let ticked = tokio::select! {
                event = watch.events.recv() => match event {
                    Ok(event) if event.app != watch.app => continue,
                    Ok(Event { change: Change::Code | Change::Status, .. }) => continue,
                    Ok(Event { change: Change::Data, .. }) | Err(RecvError::Lagged(_)) => false,
                    Ok(_) => true,
                    Err(RecvError::Closed) => return None,
                },
                _ = watch.check.tick() => true,
            };
            authenticate(&watch.token, &watch.headers).await.ok()?;
            if !ticked {
                return Some((Ok::<_, std::convert::Infallible>("data\n"), watch));
            }
            let now = released(&watch.app);
            if now != watch.released {
                watch.released = now;
                return Some((Ok("code\n"), watch));
            }
            // Something to send, so a page that is gone is noticed.
            return Some((Ok("\n"), watch));
        }
    });
    let mut response = Body::from_stream(stream).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
