//! Apps behind a sign-in page, such as Cloudflare Access.
//!
//! An App's page has an opaque origin, so a browser sends the sign-in page's
//! cookies with none of the files the page asks for, and it stays blank. When
//! the page itself is served, those cookies are given out once more, for that
//! page's own files only. Reaching them still takes the token in their path.

use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;

/// Cloudflare always sends its token along here, its cookie only mostly.
const CLOUDFLARE: (&str, &str) = ("CF_Authorization", "cf-access-jwt-assertion");
const MAX_AGE: u32 = 7 * 24 * 60 * 60;

/// For the routers that serve Apps' files, outside any CORS layer: these are
/// asked for with cookies, which `*` does not allow.
pub(crate) async fn files_with_cookies(request: Request, next: Next) -> Response {
    let Some(page) = page_path(request.uri().path()).map(str::to_string) else {
        return next.run(request).await;
    };
    let cookies = cookies_for(&page, request.headers());
    let mut response = next.run(request).await;
    let html = response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|kind| kind.as_bytes().starts_with(b"text/html"));
    let given = response.status().is_success() && html;
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("null"),
    );
    if given {
        for cookie in cookies {
            headers.append(header::SET_COOKIE, cookie);
        }
    }
    response
}

/// The folder all of a page's files are in, as the browser sees it.
fn page_path(path: &str) -> Option<&str> {
    let (start, parts) = if let Some(at) = path.find("/api/v1/app-assets/") {
        // {token}/{id}/{base}/
        (at + "/api/v1/app-assets/".len(), 3)
    } else if path.starts_with("/a/") {
        // {token}/files/{visitor}/{base}/{pass}/
        if path.split('/').nth(3) != Some("files") {
            return None;
        }
        ("/a/".len(), 5)
    } else {
        return None;
    };
    let (end, _) = path[start..].match_indices('/').nth(parts - 1)?;
    Some(&path[..=start + end])
}

fn cookies_for(page: &str, headers: &HeaderMap) -> Vec<HeaderValue> {
    let mut found: Vec<(&str, &str)> = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|line| line.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .collect();
    let (name, assertion) = CLOUDFLARE;
    if !found.iter().any(|(given, _)| *given == name) {
        let token = headers.get(assertion).and_then(|value| value.to_str().ok());
        found.extend(token.map(|token| (name, token)));
    }
    // One given out before comes back beside the one it was made from.
    let mut seen = std::collections::HashSet::new();
    found
        .into_iter()
        // Grove's own are for Grove; `__Host-` ones can't be kept to a folder.
        .filter(|(name, _)| !name.starts_with("__Host-") && !name.starts_with("grove"))
        .filter(|(name, _)| seen.insert(*name))
        .filter_map(|(name, value)| {
            HeaderValue::from_str(&format!(
                "{name}={value}; Path={page}; Max-Age={MAX_AGE}; HttpOnly; Secure; SameSite=None"
            ))
            .ok()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pages_folder_is_found_wherever_it_is_served() {
        for (path, folder) in [
            (
                "/api/v1/app-assets/t/app/6874/assets/a.js",
                "/api/v1/app-assets/t/app/6874/",
            ),
            (
                "/api/v1/machines/m/via/api/v1/app-assets/t/app/6874/index.html",
                "/api/v1/machines/m/via/api/v1/app-assets/t/app/6874/",
            ),
            (
                "/a/t/files/v/6874/pass/index.html",
                "/a/t/files/v/6874/pass/",
            ),
        ] {
            assert_eq!(page_path(path), Some(folder));
        }
        for path in [
            "/",
            "/a/t",
            "/a/t/info",
            "/apps/x",
            "/api/v1/app-assets/t/app",
        ] {
            assert_eq!(page_path(path), None);
        }
    }

    #[test]
    fn only_the_sign_in_pages_cookies_are_given_out_and_only_for_the_page() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static(
                "session=a=b; __Host-grove_device_1=secret; grove_share_x=secret; session=old",
            ),
        );
        headers.insert(CLOUDFLARE.1, HeaderValue::from_static("jwt"));
        let given: Vec<_> = cookies_for("/p/", &headers)
            .iter()
            .map(|cookie| cookie.to_str().unwrap().to_string())
            .collect();
        let rest = "Path=/p/; Max-Age=604800; HttpOnly; Secure; SameSite=None";
        assert_eq!(
            given,
            [
                format!("session=a=b; {rest}"),
                format!("CF_Authorization=jwt; {rest}")
            ]
        );
        assert!(cookies_for("/p/", &HeaderMap::new()).is_empty());
    }
}
