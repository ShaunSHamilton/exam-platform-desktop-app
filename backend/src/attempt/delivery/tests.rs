use reqwest::header::AUTHORIZATION;
use serde_json::json;

use super::*;

#[test]
fn delivery_is_scoped_to_the_configured_desktop_attempt() {
    let desktop = Desktop::new().unwrap();
    let cases = [
        (json!({"kind":"paper"}), Method::GET, "paper", None, None),
        (
            json!({"kind":"question","id":"a/b?#%"}),
            Method::GET,
            "questions/a%2Fb%3F%23%25",
            None,
            None,
        ),
        (
            json!({"kind":"save","id":"q","answer":{"kind":"text"}}),
            Method::PUT,
            "questions/q/answer",
            Some(br#"{"kind":"text"}"#.as_slice()),
            Some("application/json"),
        ),
        (
            json!({"kind":"play","id":"q","src":"clip"}),
            Method::POST,
            "questions/q/plays",
            Some(b"clip".as_slice()),
            None,
        ),
        (
            json!({"kind":"record","id":"q","part":1,"mime":"audio/webm","bytes":[0,255]}),
            Method::PUT,
            "questions/q/recordings/1",
            Some(b"\x00\xff".as_slice()),
            Some("audio/webm"),
        ),
        (
            json!({"kind":"recording","id":"q","part":1}),
            Method::GET,
            "questions/q/recordings/1",
            None,
            None,
        ),
        (
            json!({"kind":"pass","id":"q","part":0}),
            Method::PUT,
            "questions/q/passes/0",
            None,
            None,
        ),
        (
            json!({"kind":"submit"}),
            Method::POST,
            "submission",
            None,
            None,
        ),
    ];
    for (operation, method, path, body, mime) in cases {
        let (request, _) = desktop
            .delivery_request(serde_json::from_value(operation).unwrap(), "test-token")
            .unwrap();
        let request = request.build().unwrap();
        assert_eq!(request.method(), method);
        assert_eq!(request.url().origin(), desktop.api.origin());
        assert_eq!(
            request.url().path(),
            format!("/api/v1/desktop/attempt/{path}")
        );
        assert_eq!(request.headers()[AUTHORIZATION], "Bearer test-token");
        assert_eq!(request.body().and_then(|body| body.as_bytes()), body);
        assert_eq!(
            request
                .headers()
                .get(CONTENT_TYPE)
                .map(|v| v.to_str().unwrap()),
            mime
        );
    }
}

#[test]
fn question_ids_cannot_remove_path_segments() {
    let desktop = Desktop::new().unwrap();
    for id in ["", ".", ".."] {
        let operation = Operation::Question { id: id.into() };
        assert!(matches!(
            desktop.delivery_request(operation, "test-token"),
            Err(StatusCode::BAD_REQUEST)
        ));
    }
}
