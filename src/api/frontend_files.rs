//! How the web frontend's files are sent: compressed to other devices, and
//! kept by the browser for as long as they are good.
//!
//! Every server that hands out frontend files goes through [`deliver`]; it
//! wraps only those files. Of the API, only what can be megabytes of text is
//! compressed, by [`compressed`]; never a WebSocket.

use axum::{
    body::Body,
    extract::Request,
    http::{header, Extensions, HeaderMap, HeaderValue, Response, StatusCode, Version},
    middleware::{self, Next},
    routing::MethodRouter,
    Router,
};
use tower_http::compression::{
    predicate::{Predicate, SizeAbove},
    CompressionLayer,
};

/// Files under `/assets/` carry a hash of their content in their name.
const KEEP: &str = "public, max-age=31536000, immutable";
/// Kept too, but asked about each time; an unchanged file is answered with 304.
const ASK_FIRST: &str = "no-cache";

/// Below this, compressing saves nothing worth having.
const MIN_COMPRESSED: u64 = 1024;

/// Compression and caching for a router that serves only frontend files.
pub(crate) fn deliver(files: Router) -> Router {
    files
        .layer(
            CompressionLayer::new()
                .gzip(true)
                .compress_when(worth_compressing),
        )
        .layer(middleware::from_fn(set_policy))
}

/// An API route whose answer is compressed to other devices.
pub(crate) fn compressed(route: MethodRouter) -> MethodRouter {
    route
        .layer(
            CompressionLayer::new()
                .gzip(true)
                // The answer's length isn't among its headers yet.
                .compress_when(SizeAbove::new(MIN_COMPRESSED as u16).and(worth_compressing)),
        )
        .layer(middleware::from_fn(plain_here))
}

async fn plain_here(mut request: Request, next: Next) -> Response<Body> {
    keep_plain_here(&mut request);
    next.run(request).await
}

/// On this computer sending is free and compressing is not.
fn keep_plain_here(request: &mut Request) {
    if from_this_computer(request) {
        request.headers_mut().remove(header::ACCEPT_ENCODING);
    }
}

/// One embedded file, or 304 when the browser already has it.
pub(crate) fn embedded_file(
    path: &str,
    file: rust_embed::EmbeddedFile,
    request: &HeaderMap,
) -> Response<Body> {
    let hash: String = file.metadata.sha256_hash()[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    // Weak: the compressed and the plain file share it.
    let etag = format!("W/\"{hash}\"");
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let response = Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::ETAG, &etag);
    let response = if has_current(request, &etag) {
        response
            .status(StatusCode::NOT_MODIFIED)
            .body(Body::empty())
    } else {
        response
            .status(StatusCode::OK)
            .body(Body::from(file.data.into_owned()))
    };
    response.expect("build static file HTTP response")
}

fn has_current(request: &HeaderMap, etag: &str) -> bool {
    let opaque = |tag: &str| tag.trim().trim_start_matches("W/").to_string();
    request
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|tag| tag.trim() == "*" || opaque(tag) == opaque(etag))
}

async fn set_policy(mut request: Request, next: Next) -> Response<Body> {
    keep_plain_here(&mut request);
    let hashed = request.uri().path().starts_with("/assets/");
    let mut response = next.run(request).await;
    if let Some(policy) = cache_policy(hashed, response.status(), response.headers()) {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(policy));
    }
    response
}

/// A missing file is answered with a page, which must never be kept under the
/// file's name, so what came back decides, not the path alone.
fn cache_policy(hashed: bool, status: StatusCode, headers: &HeaderMap) -> Option<&'static str> {
    if !hashed {
        return Some(ASK_FIRST);
    }
    match content_type(headers) {
        // A bare 304: the browser's copy keeps the policy it came with.
        "" if status == StatusCode::NOT_MODIFIED => None,
        kind if kind.starts_with("text/html") => Some(ASK_FIRST),
        _ if status.is_success() || status == StatusCode::NOT_MODIFIED => Some(KEEP),
        _ => Some(ASK_FIRST),
    }
}

fn from_this_computer(request: &Request) -> bool {
    // HTTP/2 names the host in the URI, HTTP/1 in a header.
    let host = request.uri().authority().map(|it| it.as_str()).or_else(|| {
        request
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
    });
    let Some(host) = host.and_then(|host| host.parse::<axum::http::uri::Authority>().ok()) else {
        return false;
    };
    matches!(host.host(), "localhost" | "127.0.0.1" | "[::1]")
}

fn content_type(headers: &HeaderMap) -> &str {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
}

/// Text and plain fonts; pictures and woff fonts are compressed already. A 304
/// has no body, and must not relabel the copy the browser holds.
fn worth_compressing(status: StatusCode, _: Version, headers: &HeaderMap, _: &Extensions) -> bool {
    let small = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok()?.parse::<u64>().ok())
        .is_some_and(|length| length < MIN_COMPRESSED);
    let kind = content_type(headers);
    status != StatusCode::NOT_MODIFIED
        && !small
        && (kind.starts_with("text/")
            || ["javascript", "json", "svg", "wasm", "ttf"]
                .iter()
                .any(|name| kind.contains(name)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::borrow::Cow;
    use tower::ServiceExt;

    fn file(path: &str, data: &'static [u8], request: &HeaderMap) -> Response<Body> {
        let metadata = rust_embed::Metadata::__rust_embed_new([7; 32], None, None);
        let file = rust_embed::EmbeddedFile {
            data: Cow::Borrowed(data),
            metadata,
        };
        embedded_file(path, file, request)
    }

    /// Two files and, for anything else, the page.
    fn app() -> Router {
        const TEXT: &[u8] = &[b'a'; 50_000];
        deliver(Router::new().fallback(|request: Request| async move {
            let path = request.uri().path().trim_start_matches('/').to_string();
            match path.as_str() {
                "assets/main-abc.js" | "assets/font-abc.woff2" | "sw.js" => {
                    file(&path, TEXT, request.headers())
                }
                _ => file("index.html", TEXT, request.headers()),
            }
        }))
    }

    async fn get(path: &str, headers: &[(&str, &str)]) -> (Response<Body>, String) {
        let mut request = Request::builder().uri(path);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = app()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let policy = response.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .to_string();
        (response, policy)
    }

    async fn size(response: Response<Body>) -> usize {
        axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .len()
    }

    #[tokio::test]
    async fn hashed_files_are_kept_and_everything_else_is_asked_about() {
        assert_eq!(get("/assets/main-abc.js", &[]).await.1, KEEP);
        for path in ["/", "/index.html", "/sw.js", "/projects/one"] {
            assert_eq!(get(path, &[]).await.1, ASK_FIRST, "{path}");
        }
    }

    #[tokio::test]
    async fn the_page_sent_for_a_missing_file_is_never_kept() {
        let (response, policy) = get("/assets/main-old.js", &[]).await;
        assert_eq!(policy, ASK_FIRST);
        let etag = response.headers()[header::ETAG].to_str().unwrap();
        let again = get("/assets/main-old.js", &[("if-none-match", etag)]).await;
        assert_eq!(again.0.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(again.1, ASK_FIRST);
    }

    #[tokio::test]
    async fn a_file_the_browser_has_is_not_sent_again() {
        let (first, _) = get("/", &[]).await;
        let etag = first.headers()[header::ETAG].to_str().unwrap().to_string();
        let several = format!("\"other\", {etag}");
        for tag in [etag.as_str(), several.as_str(), "*"] {
            let (again, _) = get("/", &[("if-none-match", tag), ("accept-encoding", "gzip")]).await;
            assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
            assert!(!again.headers().contains_key(header::CONTENT_ENCODING));
            assert_eq!(size(again).await, 0);
        }
        let (changed, _) = get("/", &[("if-none-match", "W/\"other\"")]).await;
        assert_eq!(changed.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn text_is_compressed_for_other_devices_only() {
        let gzip = ("accept-encoding", "gzip, br");
        let (sent, _) = get("/assets/main-abc.js", &[gzip, ("host", "10.0.0.2:3001")]).await;
        assert_eq!(sent.headers()[header::CONTENT_ENCODING], "gzip");
        assert_eq!(sent.headers()[header::VARY], "accept-encoding");
        assert!(size(sent).await < 1_000);

        for host in ["localhost:3001", "127.0.0.1:3001", "[::1]:3001"] {
            let (local, _) = get("/assets/main-abc.js", &[gzip, ("host", host)]).await;
            assert!(!local.headers().contains_key(header::CONTENT_ENCODING));
            assert_eq!(size(local).await, 50_000);
        }
        let (font, _) = get("/assets/font-abc.woff2", &[gzip]).await;
        assert!(!font.headers().contains_key(header::CONTENT_ENCODING));
        let (plain, _) = get("/assets/main-abc.js", &[("host", "10.0.0.2")]).await;
        assert!(!plain.headers().contains_key(header::CONTENT_ENCODING));
    }

    #[tokio::test]
    async fn an_api_answer_is_compressed_to_other_devices_only() {
        let text = "history ".repeat(10_000);
        let ask = |host: &'static str, encoding: Option<&'static str>, text: String| async move {
            let route = compressed(axum::routing::get(|| async move { axum::Json(text) }));
            let mut request = Request::builder().uri("/").header("host", host);
            if let Some(encoding) = encoding {
                request = request.header("accept-encoding", encoding);
            }
            let response = Router::new()
                .route("/", route)
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            let gzip = response.headers().get(header::CONTENT_ENCODING).is_some();
            let kept = response.headers().contains_key(header::CACHE_CONTROL);
            (gzip, kept, size(response).await)
        };
        let (gzip, kept, sent) = ask("192.168.1.5:3900", Some("gzip, br"), text.clone()).await;
        assert!(gzip && !kept && sent < text.len() / 10);
        for (host, encoding) in [
            ("localhost:3001", Some("gzip")),
            ("127.0.0.1:3001", Some("gzip")),
            ("192.168.1.5:3900", None),
        ] {
            let (gzip, _, sent) = ask(host, encoding, text.clone()).await;
            assert!(!gzip && sent > text.len(), "{host}");
        }
        assert!(
            !ask("192.168.1.5:3900", Some("gzip"), "short".into())
                .await
                .0
        );
    }
}
