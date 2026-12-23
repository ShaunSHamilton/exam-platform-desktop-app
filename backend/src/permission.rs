use tauri::{
    Manager, Url, Webview,
    webview::{PermissionKind, PermissionResponse},
};

/// WebKitGTK refuses everything that is not allowed here. It has no prompt of its own.
pub fn permission(webview: Webview, kind: PermissionKind) -> PermissionResponse {
    let media = matches!(kind, PermissionKind::Microphone | PermissionKind::Camera);
    if !media || webview.label() != "main" {
        return PermissionResponse::Default;
    }

    let dev_url = webview
        .config()
        .build
        .dev_url
        .as_ref()
        .filter(|_| tauri::is_dev());
    if webview.url().is_ok_and(|url| is_app_url(&url, dev_url)) {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    match dev_url {
        Some(dev) => url.origin() == dev.origin(),
        None => {
            url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_requires_the_configured_origin() {
        let dev = Url::parse("http://localhost:1420").unwrap();
        assert!(is_app_url(&dev.join("/practice").unwrap(), Some(&dev)));
        assert!(!is_app_url(
            &Url::parse("http://localhost:1421").unwrap(),
            Some(&dev)
        ));
    }

    #[test]
    fn packaged_app_requires_the_local_tauri_origin() {
        assert!(is_app_url(
            &Url::parse("tauri://localhost/practice").unwrap(),
            None
        ));
        for url in [
            "http://localhost:1420",
            "tauri://example.org",
            "https://localhost",
        ] {
            assert!(!is_app_url(&Url::parse(url).unwrap(), None));
        }
    }
}
