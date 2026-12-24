# Proctoring

The exam API sends the settings of an exam as `proctoring`, once when the app connects and again with the paper. Both must be the same. An exam that is not monitored sends `{}` when the app connects.

Every setting can be left out. Some need others: `screenshots` needs `triggers`, `maxWidth` and `maxHeight`, `software` needs `watch`, and `gaze` needs `awaySeconds`.

Signals are evidence for a person to review. None of them proves cheating, and the app never ends an exam because of one.

## Settings

| Setting | Value | Effect |
| --- | --- | --- |
| `events` | list of event kinds | Which events to report |
| `screenshots.triggers` | list of event kinds | Which events also take a screenshot |
| `screenshots.maxWidth`, `maxHeight` | 1 to 3840 | Largest size of a screenshot |
| `screenshots.intervalSeconds` | 30 to 3600 | Also take one about this often. Needs `Interval` in `triggers` |
| `screenshots.awaySeconds` | 5 to 600 | Repeat while the candidate is in another window. Needs `WindowFocus` in `triggers` |
| `screenshots.required` | boolean | The exam only starts if a test screenshot works |
| `screenshots.allDisplays` | boolean | Every display side by side instead of one |
| `focusedApp` | boolean | Add the name of the app the candidate switched to |
| `restrictedInput` | `Detect`, `Block` | Copy, cut, paste, right-click, print, Print Screen. Print Screen cannot be blocked, only reported |
| `contentProtection` | boolean | Hide the exam window from recording and sharing. It shows for a moment while the app takes its own screenshot |
| `monitors` | `Detect`, `AllowDisable`, `Block` | More than one display. `AllowDisable` offers to turn them off on Windows. `Block` covers them |
| `software.watch` | list of categories | Look for such software |
| `software.apps` | up to 100 names of up to 100 bytes | Also look for these programs |
| `software.mustClose` | boolean | The exam only starts once everything found is closed |
| `webcam` | boolean | Show the candidate their camera |
| `faceDetection` | boolean | Notice when no face is there |
| `multipleFaces` | boolean | Notice more than one face |
| `virtualCamera` | `Detect`, `Block` | Cameras that are software. Needs `webcam`, `faceDetection`, `multipleFaces` or `gaze`, since the camera stays off otherwise |
| `gaze.awaySeconds` | 2 to 60 | Notice looks away from the screen of this length |
| `microphone` | `Voice`, `Sound` | Notice voices, or voices and other loud sounds |

Setting values outside these ranges stop the exam from opening. So does a value that the installed version does not know, such as a new event kind. A setting it does not know is ignored, so the exam API should check the version first. It is in the `User-Agent` of every request, for example `exam-platform-desktop-app/1.2.3 (windows)`.

## Events

Events go to `POST attempt/events` as JSON. Screenshots go to `POST attempt/screenshots` as JPEG, with the same fields in the query. Each has `kind`, `questionId` and `at`, the time in milliseconds when it happened.

An event is only reported when its kind is in `events` or `triggers` **and** its setting is on.

| Kind | Fields | Setting |
| --- | --- | --- |
| `WindowFocus` | `focused`, `app`? | |
| `WindowState` | `minimized` | |
| `QuestionNavigation` | `toQuestionId` | |
| `QuestionSubmission` | | |
| `Interval` | screenshots only | `screenshots.intervalSeconds` |
| `RestrictedInput` | `input`: `Copy`, `Cut`, `Paste`, `ContextMenu`, `Print`, `PrintScreen`; `blocked` | `restrictedInput` |
| `ConnectionLost` | `offlineMs` | |
| `Suspended` | `durationMs` | |
| `MonitoringStatus` | `component`, `working` | |
| `Displays` | `count`, `mirrored` | `monitors` |
| `Software` | `category`, `app`, `running` | `software` |
| `FaceLost` | | `faceDetection` |
| `FaceReturned` | `absentMs` | `faceDetection` |
| `MultipleFaces` | `count` | `multipleFaces` |
| `VirtualCamera` | `name`, `blocked` | `virtualCamera` |
| `GazeAway` | `direction`: `Left`, `Right`, `Up`, `Down` as the candidate sees it; `repeated` | `gaze` |
| `GazeReturned` | `awayMs` | `gaze` |
| `Noise` | `voice` | `microphone` |
| `NoiseEnded` | `voice`, `durationMs` | `microphone` |

- `component` is `Screenshots`, `ExamWindow`, `ContentProtection`, `Displays`, `Camera`, `FaceDetection`, `FaceModel`, `Microphone` or `Software`. Only changes are reported.
- `category` is `Meeting`, `Chat`, `Recording`, `RemoteControl`, `Assistant`, `HiddenWindow`, `VirtualMachine`, `RemoteSession`, or `Other` for a match from `software.apps`.
- Some kinds come in pairs, such as `Noise` and `NoiseEnded`. Without the second one, nobody knows how long it lasted: it may have gone on until the end, not be in `events`, or be lost.
- Reports wait during an outage and arrive later, in order. A report whose answer got lost is sent again, so two reports that are equal in every field are one. Compare every field: two programs found at once share `kind`, `at` and `questionId`.
- Reports can also get lost. They wait only in memory, up to 200 reports and 128 MB of screenshots, and submitting waits for them only 10 seconds.

## What stays on the device

Camera pictures and sound are checked on the device and then dropped. Only events and screenshots of the display are sent.

- A screenshot shows whatever is on the display: other windows with their titles, and the camera preview if the exam shows it.
- Of the software that runs, only names that match `software` are sent. Window titles are read to find browser calls but never sent as text.
- `focusedApp` sends the name of any app the candidate switches to, on the list or not.

## Limits by system

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Screenshots | yes | after the candidate allows it | X11, or as the desktop allows on Wayland |
| `contentProtection` | Windows 10 2004 and later | best effort, macOS 15 can ignore it | no |
| `monitors: "Block"` | yes | not tested | X11 only |
| `monitors: "AllowDisable"` | yes | opens the settings | opens the settings |
| `focusedApp`, browser calls | yes | after the candidate allows screen recording | X11 only |
| `HiddenWindow` | yes | no | no |

What an exam asks for but the system cannot do is reported as `MonitoringStatus`.
