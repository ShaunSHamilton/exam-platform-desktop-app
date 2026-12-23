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
            .delivery_request(
                serde_json::from_value(operation).unwrap(),
                "test-token",
                &Policy::default(),
            )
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
fn proctoring_uses_only_the_paper_permissions_and_exam_origin() {
    let desktop = Desktop::new().unwrap();
    let policy = Policy::from_paper(&json!({"proctoring": {
        "events": ["WindowFocus"],
        "screenshots": {"triggers":["QuestionNavigation", "FaceLost"], "maxWidth":640, "maxHeight":360}
    }})).unwrap();
    let focus = json!({"kind":"WindowFocus", "at":123, "questionId":"q", "focused":false});
    let navigation =
        json!({"kind":"QuestionNavigation", "at":456, "questionId":"q", "toQuestionId":"a&b"});
    let build = |kind: &str, event: &Value, policy: &Policy| {
        let operation = serde_json::from_value(json!({"kind":kind,"event":event})).unwrap();
        desktop
            .delivery_request(operation, "test-token", policy)
            .map(|(req, _)| req.build().unwrap())
    };
    assert!(build("event", &focus, &Policy::default()).is_err());
    assert!(build("screenshot", &navigation, &Policy::default()).is_err());
    assert!(build("screenshot", &focus, &policy).is_err());
    assert!(build("event", &navigation, &policy).is_err());
    assert!(
        build(
            "screenshot",
            &json!({"kind":"FaceLost", "at":1, "questionId":"q"}),
            &policy
        )
        .is_err()
    );
    let report = build("event", &focus, &policy).unwrap();
    let shot = build("screenshot", &navigation, &policy).unwrap();
    for req in [&report, &shot] {
        assert_eq!(req.method(), Method::POST);
        assert_eq!(req.headers()[AUTHORIZATION], "Bearer test-token");
        assert_eq!(req.url().origin(), desktop.api.origin());
    }
    assert_eq!(report.url().path(), "/api/v1/desktop/attempt/events");
    assert_eq!(
        serde_json::from_slice::<Value>(report.body().unwrap().as_bytes().unwrap()).unwrap(),
        focus
    );
    assert_eq!(shot.url().path(), "/api/v1/desktop/attempt/screenshots");
    assert_eq!(shot.headers()[CONTENT_TYPE], "image/jpeg");
    let query = shot
        .url()
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(query["kind"], "QuestionNavigation");
    assert_eq!(query["questionId"], "q");
    assert_eq!(query["toQuestionId"], "a&b");
    assert_eq!(query["at"], "456");
}

#[test]
fn paper_enables_face_and_monitor_features() {
    let policy = Policy::from_paper(&json!({"proctoring": {
        "faceDetection": true,
        "monitors": "AllowDisable",
        "screenshots": {"triggers":["FaceLost", "QuestionSubmission"], "maxWidth":640, "maxHeight":360}
    }})).unwrap();
    #[cfg(windows)]
    assert!(policy.allow_disable());
    for kind in ["FaceLost", "QuestionSubmission"] {
        let event = serde_json::from_value(json!({"kind":kind, "at":1, "questionId":"q"})).unwrap();
        assert!(policy.screenshot(&event).is_some());
    }
}

#[test]
fn optional_signals_need_their_setting_and_their_trigger() {
    let desktop = Desktop::new().unwrap();
    let input = json!({"kind":"RestrictedInput", "at":1, "questionId":"q", "input":"Paste", "blocked":true});
    let interval = json!({"kind":"Interval", "at":1, "questionId":"q"});
    let state = json!({"kind":"WindowState", "at":1, "questionId":"q", "minimized":true});
    let allowed = |kind: &str, event: &Value, policy: &Policy| {
        let operation = serde_json::from_value(json!({"kind":kind,"event":event})).unwrap();
        desktop
            .delivery_request(operation, "test-token", policy)
            .ok()
            .map(|(req, _)| req.build().unwrap())
    };
    let triggers = json!(["RestrictedInput", "Interval", "WindowState"]);
    let bare = Policy::from_paper(&json!({"proctoring": {
        "events": triggers,
        "screenshots": {"triggers":triggers, "maxWidth":640, "maxHeight":360}
    }}))
    .unwrap();
    for event in [&input, &interval] {
        assert!(allowed("event", event, &bare).is_none());
        assert!(allowed("screenshot", event, &bare).is_none());
    }
    assert!(allowed("event", &state, &bare).is_some());
    let full = Policy::from_paper(&json!({"proctoring": {
        "events": triggers,
        "restrictedInput": "Block",
        "screenshots": {"triggers":triggers, "maxWidth":640, "maxHeight":360, "intervalSeconds":60}
    }}))
    .unwrap();
    assert!(allowed("event", &interval, &full).is_none());
    assert!(allowed("screenshot", &interval, &full).is_some());
    let shot = allowed("screenshot", &input, &full).unwrap();
    let query = shot.url().query().unwrap();
    assert!(query.contains("input=Paste") && query.contains("blocked=true"));
}

#[test]
fn the_switched_app_is_named_natively_and_never_by_the_page() {
    let mut event: Event = serde_json::from_value(
        json!({"kind":"WindowFocus", "at":1, "questionId":"q", "focused":false, "app":"Forged"}),
    )
    .unwrap();
    assert!(event.lost_focus());
    assert!(serde_json::to_value(&event).unwrap().get("app").is_none());
    event.set_app(Some("Notepad".into()));
    assert_eq!(serde_json::to_value(&event).unwrap()["app"], "Notepad");
    let returned: Event = serde_json::from_value(
        json!({"kind":"WindowFocus", "at":1, "questionId":"q", "focused":true}),
    )
    .unwrap();
    assert!(!returned.lost_focus());
}

#[test]
fn displays_are_reported_and_covered_only_when_the_exam_asks() {
    let event = json!({"kind":"Displays", "at":1, "questionId":"q", "count":2, "mirrored":true});
    let event: Event = serde_json::from_value(event).unwrap();
    for (monitors, reports, covers) in [
        (json!(null), false, false),
        (json!("Detect"), true, false),
        (json!("Block"), true, true),
    ] {
        let paper = json!({"proctoring": {"events": ["Displays"], "monitors": monitors}});
        let policy = Policy::from_paper(&paper).unwrap();
        assert_eq!(policy.reports(&event), reports);
        assert_eq!(policy.cover_displays(), covers);
    }
}

#[test]
fn software_is_reported_only_with_its_setting() {
    let desktop = Desktop::new().unwrap();
    let event = json!({
        "kind":"Software", "at":1, "questionId":"q",
        "category":"Recording", "app":"OBS Studio", "running":true
    });
    let policy = |software: Value| {
        let triggers = json!(["Software"]);
        Policy::from_paper(&json!({"proctoring": {
            "events": triggers, "software": software,
            "screenshots": {"triggers":triggers, "maxWidth":640, "maxHeight":360}
        }}))
    };
    let parsed: Event = serde_json::from_value(event.clone()).unwrap();
    assert!(!policy(json!(null)).unwrap().reports(&parsed));
    let on = policy(json!({"watch": ["Recording"], "apps": ["notes"]})).unwrap();
    assert!(on.reports(&parsed));
    let operation = serde_json::from_value(json!({"kind":"screenshot","event":event})).unwrap();
    let (request, _) = desktop
        .delivery_request(operation, "test-token", &on)
        .unwrap();
    let request = request.build().unwrap();
    let query = request.url().query().unwrap();
    assert!(query.ends_with("category=Recording&app=OBS+Studio&running=true"));
    for (away_seconds, valid) in [(1, false), (2, true), (60, true), (61, false)] {
        let paper = json!({"proctoring": {"gaze": {"awaySeconds": away_seconds}}});
        assert_eq!(Policy::from_paper(&paper).is_ok(), valid);
    }
    for apps in [
        json!([" "]),
        json!(["a".repeat(101)]),
        json!(vec!["a"; 101]),
    ] {
        assert!(policy(json!({"watch": [], "apps": apps})).is_err());
    }
}

#[test]
fn outage_and_status_reports_survive_the_body_and_the_query() {
    let desktop = Desktop::new().unwrap();
    let triggers = json!(["ConnectionLost", "Suspended", "MonitoringStatus"]);
    let policy = Policy::from_paper(&json!({"proctoring": {
        "events": triggers,
        "screenshots": {"triggers":triggers, "maxWidth":640, "maxHeight":360, "required":true}
    }}))
    .unwrap();
    assert!(policy.requires_screenshots());
    for (event, expected) in [
        (
            json!({"kind":"ConnectionLost", "at":1, "questionId":"q", "offlineMs":4500}),
            "offlineMs=4500",
        ),
        (
            json!({"kind":"Suspended", "at":1, "questionId":"q", "durationMs":60000}),
            "durationMs=60000",
        ),
        (
            json!({"kind":"MonitoringStatus", "at":1, "questionId":"q", "component":"Camera", "working":false}),
            "component=Camera&working=false",
        ),
    ] {
        let build = |kind: &str| {
            let operation = serde_json::from_value(json!({"kind":kind,"event":event})).unwrap();
            let (request, _) = desktop
                .delivery_request(operation, "test-token", &policy)
                .unwrap();
            request.build().unwrap()
        };
        let body = build("event");
        let body: Value = serde_json::from_slice(body.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body, event);
        assert!(
            build("screenshot")
                .url()
                .query()
                .unwrap()
                .ends_with(expected)
        );
    }
}

#[test]
fn question_ids_cannot_remove_path_segments() {
    let desktop = Desktop::new().unwrap();
    for id in ["", ".", ".."] {
        let operation = Operation::Question { id: id.into() };
        assert!(matches!(
            desktop.delivery_request(operation, "test-token", &Policy::default()),
            Err(StatusCode::BAD_REQUEST)
        ));
    }
}
