# Desktop app HTTP API

## Live attempt lifecycle (implemented)

All paths below are relative to `EXAMS_API_URL` (`http://127.0.0.1:13001` in development).
The web app handles sign-in and registration, then passes a one-time, 64-digit hexadecimal
launch code via `fcc-exam-platform://<exams-api-host>/connect?code=<code>`.

Lifecycle requests use `Authorization: Bearer <credential>` and no body.
The client accepts any `2xx` status.

| Method | Path                                 | Bearer credential        | Success response and effect                                                                                                                        |
| ------ | ------------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/desktop/session`            | Launch code              | Consume the code and return `{"token":"<connection-token>","expires_in":1200}`. The attempt stays `REGISTERED`.                                    |
| POST   | `/api/v1/desktop/attempt`            | Connection token         | Start the attempt and return `{"token":"<exam-token>","expires_in":3900,"prompt":"…"}` (60-minute example). The client loads questions separately. |
| POST   | `/api/v1/desktop/attempt/submission` | Exam token               | Mark the attempt `SUBMITTED` and revoke the session. Response body ignored.                                                                        |
| DELETE | `/api/v1/desktop/session`            | Connection or exam token | Close the session and mark the attempt `INCOMPLETE`. Never overwrite `SUBMITTED`. Response body ignored.                                           |

`expires_in` is an unsigned integer in seconds. The connection lasts 20 minutes.
Starting replaces both the token and timer with a fresh lifetime of the exam
duration plus 5 minutes. Tokens stay in Rust memory.

Return `401` for an invalid or expired credential. The candidate must reconnect
from the web app. The client treats other non-`2xx` statuses, malformed required
responses, and network failures as service errors. It does not follow redirects.
Requests time out after 10 seconds, except recording uploads (60 seconds) and best-effort `DELETE /api/v1/desktop/session` (3 seconds).

Outside development, the app also checks for [updates](../README.md) on launch,
before redeeming a code, and before starting an attempt. These checks use the
release servers, not the Exams API.

## Exam delivery (client implemented, eAPI handlers stubbed)

`MOCK_DATA=true` selects the [in-process practice service](../frontend/practice/service.ts)
and disables live links. Otherwise [`ExamApi`](../frontend/exam/api.ts) uses the
[native delivery command](../backend/src/attempt/delivery.rs) after start. It sends the
exam bearer token to eAPI, including for media. Submission uses the lifecycle route
above exactly once. There is no fallback to practice on network errors.

`:id` is a question ID encoded as one URL segment. `:part` is a zero-based
speaking turn.

| Method | Path                                                     | Request body                                                     | `2xx` response                                |
| ------ | -------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- |
| GET    | `/api/v1/desktop/attempt/paper`                          | None                                                             | `Paper` JSON                                  |
| GET    | `/api/v1/desktop/attempt/questions/:id`                  | None                                                             | One question with saved progress (JSON below) |
| PUT    | `/api/v1/desktop/attempt/questions/:id/answer`           | `Answer` JSON, replacing the previous answer                     | None                                          |
| POST   | `/api/v1/desktop/attempt/questions/:id/plays`            | Raw `Clip.src` string, not JSON                                  | Audio bytes and `Plays-Remaining` header      |
| PUT    | `/api/v1/desktop/attempt/questions/:id/recordings/:part` | Nonempty audio bytes, `Content-Type` set to the blob's MIME type | None                                          |
| GET    | `/api/v1/desktop/attempt/questions/:id/recordings/:part` | None                                                             | Saved audio bytes with their MIME type        |
| PUT    | `/api/v1/desktop/attempt/questions/:id/passes/:part`     | None                                                             | Mark the turn passed without audio            |

### JSON and state

See [`model.ts`](../frontend/exam/model.ts) for the exact JSON types and
[practice questions](../public/practice/questions/) for example `Question` objects.

- `Paper` contains `title`, `minutes`, `finishLabel` and ordered `sections` of
  `{title, ids}`. Optional `labels` and `statuses` map IDs to display strings
  and `empty`, `partial` or `answered`, respectively. Do not include questions.
- Question responses contain `item` (`Question`), `progress` and optional
  `readMs` (remaining reading time in milliseconds). For example:

```json
{
  "item": {
    "id": "q1",
    "prompt": "Describe your day.",
    "task": { "kind": "write", "readSeconds": 30 }
  },
  "progress": { "plays": {}, "takes": [] },
  "readMs": 12000
}
```

Restore `progress.answer` if saved. `plays` maps clip sources to **used** plays;
`takes` lists settled turns in order (`recorded` or `passed`). Only recordings
count toward completion. Start the reading deadline on first delivery; revisits
must not reset it. Send `readMs`, not the client's local `progress.readUntil`.

Saving an answer uses `application/json`. Accept partial answers and validate them
against the delivered task. All indices are zero-based.

| Task                      | Example `Answer`                       | Interpretation                                                  |
| ------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| `gaps`, `fields`, `write` | `{"kind":"text","values":["red",""]}`  | Values in reading order; use one string for `write`.            |
| `choice`, `match`         | `{"kind":"choice","choices":[[1],[]]}` | Option indices per row; multiple selections only where enabled. |
| `order`                   | `{"kind":"order","order":[2,0,1]}`     | Permutation of item indices.                                    |
| `speak`                   | No JSON answer                         | Record or pass only the next turn (`takes.length`), once.       |

### Media and errors

Enforce timing, recording formats and play budgets on the server. Resolve `src`
only against clips allowed for the current question and turn. Spend one play per
successful grant. Return the **remaining** count as decimal digits, including
`0` for the last grant. A missing or invalid count raises `ExamError(502)`.

`ExamApi` throws `ExamError(status)` for any non-`2xx` response and ignores the
error body. Practice uses `404` for unknown questions and `409` for conflicts
such as an inactive question, an unexpired reading period, an invalid answer,
an exhausted clip, an out-of-order turn or an already submitted attempt.
