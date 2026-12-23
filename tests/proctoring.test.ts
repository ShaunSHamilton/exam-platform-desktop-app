import { describe, expect, test } from "bun:test";
import { ExamApi, type ExamRequest } from "../frontend/exam/api";
import type { ProctorSignal } from "../frontend/exam/model";
import { FaceWatch, PictureWatch, isVirtualCamera } from "../frontend/exam/proctoring/vision/watch";
import { openCamera } from "../frontend/exam/proctoring/camera";
import { openDetector } from "../frontend/exam/proctoring/vision/detector";
import { goOffline } from "../frontend/exam/proctoring/vision/offline";
import { FocusWatch } from "../frontend/exam/proctoring/focus";
import { SoftwareChanges } from "../frontend/exam/proctoring/software";
import { DisplayChanges } from "../frontend/exam/proctoring/displays";
import { watchSuspend } from "../frontend/exam/proctoring/wait";
import { restrictedKey, watchInput } from "../frontend/exam/proctoring/input";
import { jitter } from "../frontend/exam/proctoring/proctoring";
import { Reports } from "../frontend/exam/proctoring/reports";

const focus = { kind: "WindowFocus", focused: false } as const;
const navigation = { kind: "QuestionNavigation", toQuestionId: "b" } as const;
const signals: ProctorSignal[] = [
  focus,
  navigation,
  { kind: "QuestionSubmission" },
  { kind: "FaceLost" },
];
const screenshots = { maxWidth: 640, maxHeight: 480, triggers: signals.map(({ kind }) => kind) };

function recorder() {
  const requests: ExamRequest[] = [];
  const api = new ExamApi(async (request) => {
    requests.push(request);
    return new Response();
  });
  return { api, requests };
}

test("an unmonitored paper, a camera preview and display detection never report", async () => {
  const { api, requests } = recorder();
  for (const config of [{}, { webcam: true, monitors: "Detect" as const }]) {
    const reports = new Reports(api, config, () => {});
    for (const signal of signals) reports.signal("a", signal);
  }
  expect(requests).toEqual([]);
});

test("focus and navigation events and screenshot triggers are independent", async () => {
  const { api, requests } = recorder();
  const reports = new Reports(api, { events: ["WindowFocus"], screenshots }, () => {});
  for (const signal of signals) reports.signal("a", signal);
  await reports.submit();
  const at = expect.any(Number);
  expect(requests).toMatchObject([
    { kind: "event", event: { ...focus, questionId: "a", at } },
    { kind: "screenshot", event: { ...focus, questionId: "a", at } },
    { kind: "screenshot", event: { ...navigation, questionId: "a", at } },
    { kind: "screenshot", event: { kind: "QuestionSubmission", questionId: "a", at } },
    { kind: "submit" },
  ]);
});

/** One count for each half second. */
function watchFaces(counts: number[]) {
  const watch = new FaceWatch();
  return counts.flatMap((faces, i) =>
    watch.next(faces, i * 500).map((signal) => [i / 2, signal] as const),
  );
}
const repeated = (faces: number, seconds: number) => Array<number>(seconds * 2).fill(faces);

test("a face counts as lost after two seconds and as back after one", () => {
  const counts = [
    ...repeated(1, 2),
    ...repeated(0, 1),
    ...repeated(1, 1),
    ...repeated(0, 4),
    1, // A glimpse is not a return.
    ...repeated(0, 1),
    ...repeated(1, 3),
  ];
  expect(watchFaces(counts)).toEqual([
    [6, { kind: "FaceLost" }],
    [10.5, { kind: "FaceReturned", absentMs: 5500 }],
  ]);
});

test("a face that never shows up is reported too, but later", () => {
  expect(watchFaces(repeated(0, 20))).toEqual([[10, { kind: "FaceLost" }]]);
  const watch = new FaceWatch();
  expect([watch.end(0), watch.end(500)]).toEqual([[{ kind: "FaceLost" }], []]);
  // The camera works again after a retry.
  expect([watch.next(1, 4000), watch.next(1, 5000)]).toEqual([
    [],
    [{ kind: "FaceReturned", absentMs: 4000 }],
  ]);
});

test("what was only suspected does not survive a camera that stops", () => {
  const watch = new FaceWatch();
  watch.end(0);
  expect([watch.next(2, 1000), watch.end(1500)]).toEqual([[], []]);
  expect([watch.next(2, 60_000), watch.next(2, 61_000)]).toEqual([
    [],
    [{ kind: "FaceReturned", absentMs: 60_000 }],
  ]);
  expect(watch.next(2, 61_500)).toEqual([{ kind: "MultipleFaces", count: 2 }]);
});

test("more than one face is reported once until the candidate is alone again", () => {
  const passing = [...repeated(1, 1), 2, 2, ...repeated(1, 2)];
  expect(watchFaces(passing)).toEqual([]);
  expect(watchFaces([2, 1, 1, 2, 1, 1, 2])).toEqual([]);
  const visit = [2, 2, 1, 2, 3, ...repeated(2, 3), ...repeated(1, 2), ...repeated(2, 3)];
  expect(watchFaces(visit)).toEqual([[1.5, { kind: "MultipleFaces", count: 2 }]]);
  const twice = [...repeated(3, 3), ...repeated(1, 6), ...repeated(2, 3)];
  expect(watchFaces(twice)).toEqual([
    [1.5, { kind: "MultipleFaces", count: 3 }],
    [10.5, { kind: "MultipleFaces", count: 2 }],
  ]);
});

test("each camera signal needs its own setting", () => {
  const { api, requests } = recorder();
  const events = [
    "FaceLost",
    "FaceReturned",
    "MultipleFaces",
    "VirtualCamera",
    "GazeAway",
    "GazeReturned",
    "Noise",
    "NoiseEnded",
  ] as const;
  const found: ProctorSignal[] = [
    { kind: "FaceLost" },
    { kind: "FaceReturned", absentMs: 1 },
    { kind: "MultipleFaces", count: 2 },
    { kind: "VirtualCamera", name: "OBS Virtual Camera", blocked: false },
    { kind: "GazeAway", direction: "Left", repeated: false },
    { kind: "GazeReturned", awayMs: 1 },
    { kind: "Noise", voice: true },
    { kind: "NoiseEnded", voice: true, durationMs: 1 },
  ];
  for (const setting of [
    {},
    { faceDetection: true },
    { multipleFaces: true },
    { virtualCamera: "Detect" as const },
    { gaze: { awaySeconds: 4 } },
    { microphone: "Voice" as const },
  ]) {
    const reports = new Reports(api, { events: [...events], ...setting }, () => {});
    found.forEach((signal) => reports.signal("q", signal));
  }
  expect(requests.map((request) => "event" in request && request.event.kind)).toEqual([...events]);
});

test("a covered and a frozen camera are told apart from a working one", () => {
  const picture = (level: number) => ({ data: new Uint8ClampedArray(64 * 4).fill(level) });
  const watch = new PictureWatch();
  expect(watch.next(picture(3), 0)).toEqual({ fresh: true, problem: "dark" });
  expect(watch.next(picture(90), 500)).toEqual({ fresh: true, problem: undefined });
  expect(watch.next(picture(90), 10_000)).toEqual({ fresh: false, problem: undefined });
  expect(watch.next(picture(90), 10_500)).toEqual({ fresh: false, problem: "frozen" });
  expect(watch.next(picture(91), 11_000)).toEqual({ fresh: true, problem: undefined });
});

test("a virtual camera is replaced by the first real one that works", async () => {
  const stopped: string[] = [];
  const names: Record<string, string> = { "": "OBS Virtual Camera", b: "ManyCam", d: "Webcam" };
  const devices = [
    { kind: "audioinput", label: "Microphone", deviceId: "m" },
    { kind: "videoinput", label: "OBS Virtual Camera", deviceId: "o" },
    { kind: "videoinput", label: "", deviceId: "hidden" },
    { kind: "videoinput", label: "Busy camera", deviceId: "a" },
    { kind: "videoinput", label: "Looks real", deviceId: "b" },
    { kind: "videoinput", label: "Webcam", deviceId: "d" },
  ];
  const media = {
    async getUserMedia({ video }: { video: { deviceId?: { exact: string } } }) {
      const label = names[video.deviceId?.exact ?? ""];
      if (!label) throw new Error("busy");
      const track = { label, stop: () => void stopped.push(label) };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    },
    enumerateDevices: async () => devices,
  };
  Object.defineProperty(navigator, "mediaDevices", { value: media, configurable: true });
  const found: string[] = [];
  const label = async (mode?: "Detect" | "Block", signal = new AbortController().signal) =>
    (await openCamera(mode, signal, (name) => void found.push(name))).getVideoTracks()[0]!.label;
  try {
    expect([await label(), await label("Detect")]).toEqual(Array(2).fill("OBS Virtual Camera"));
    expect([found, stopped]).toEqual([["OBS Virtual Camera"], []]);
    expect(await label("Block")).toBe("Webcam");
    expect(stopped).toEqual(["ManyCam", "OBS Virtual Camera"]);
    // A camera test that is closed halfway leaves no camera on.
    const { enumerateDevices } = media;
    const controller = new AbortController();
    media.enumerateDevices = async () => {
      stopped.length = 0;
      controller.abort();
      expect(stopped).toEqual(["OBS Virtual Camera"]);
      return devices;
    };
    await expect(label("Block", controller.signal)).rejects.toThrow();
    expect(stopped).not.toContain("Webcam");
    media.enumerateDevices = enumerateDevices;
    devices.pop();
    await expect(label("Block")).rejects.toThrow("Virtual cameras are not allowed");
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("virtual cameras are recognized by name, and phones and webcams are not", () => {
  const virtual = ["OBS Virtual Camera", "ManyCam Virtual Webcam", "Dummy video device (0x0000)"];
  const real = ["Integrated Camera (13d3:5463)", "USB UVCam", "UVCamera", "DroidCam"];
  expect(virtual.map(isVirtualCamera)).toEqual([true, true, true]);
  expect(real.map(isVirtualCamera)).toEqual([false, false, false, false]);
});

test("the face model can only reach files of this app", async () => {
  const reached: string[] = [];
  const scope = {
    location: new URL("tauri://localhost/assets/worker.js"),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      reached.push(`${String(input)} ${init?.redirect}`);
      return new Response();
    },
    XMLHttpRequest: class {},
    WebSocket: class {},
  } as Parameters<typeof goOffline>[0] & { [name: string]: unknown };
  goOffline(scope);
  await scope.fetch("/proctoring/face_landmarker.task", { redirect: "follow" });
  for (const address of ["https://example.com/log", "http://localhost/log", "tauri://elsewhere/"]) {
    await expect(scope.fetch(address)).rejects.toThrow("Blocked");
    await expect(scope.fetch(new URL(address))).rejects.toThrow("Blocked");
  }
  expect(reached).toEqual(["/proctoring/face_landmarker.task error"]);
  expect([scope.XMLHttpRequest, scope.WebSocket]).toEqual([undefined, undefined]);
});

test("the basic face check takes over when the model fails, at once or later", async () => {
  const closed: string[] = [];
  const frame = {} as ImageData;
  const basic = async () => ({
    full: false,
    see: async () => ({ faces: 1 }),
    close: () => void closed.push("basic"),
  });
  const missing = await openDetector(false, {
    model: () => Promise.reject(new Error("no SIMD")),
    basic,
  });
  expect([missing.full, await missing.see(frame)]).toEqual([false, { faces: 1 }]);
  let works = true;
  const model = async () => ({
    full: true,
    see: async () => {
      if (!works) throw new Error("too slow");
      return { faces: 2 };
    },
    close: () => void closed.push("model"),
  });
  const detector = await openDetector(false, { model, basic });
  expect([detector.full, await detector.see(frame)]).toEqual([true, { faces: 2 }]);
  works = false;
  expect(await detector.see(frame)).toBeUndefined();
  expect([detector.full, await detector.see(frame)]).toEqual([false, { faces: 1 }]);
  detector.close();
  expect(closed).toEqual(["model", "basic"]);
});

test("submission waits for pending reports, even on failure, and suspends new ones", async () => {
  const pending = Promise.withResolvers<Response>();
  const requests: string[] = [];
  let failures = 0;
  const api = new ExamApi(async ({ kind }) => {
    requests.push(kind);
    return kind === "event" ? pending.promise : new Response();
  });
  const reports = new Reports(api, { events: ["QuestionNavigation"] }, () => failures++);
  reports.signal("a", navigation);
  const submission = reports.submit();
  reports.signal("a", navigation);
  expect(requests).toEqual(["event"]);
  pending.resolve(new Response(null, { status: 500 }));
  await submission;
  reports.signal("a", navigation);
  expect(requests).toEqual(["event", "submit"]);
  expect(failures).toBe(1);
});

test("navigation waits for the frame but not its upload; submission waits for both", async () => {
  const upload = Promise.withResolvers<Response>();
  let captured: ((taken: boolean) => void) | undefined;
  let submitted = false;
  const api = new ExamApi(async (request) => {
    if (request.kind === "screenshot") {
      captured = request.captured;
      return upload.promise;
    }
    submitted = true;
    return new Response();
  });
  const reports = new Reports(api, { screenshots }, () => {});
  const frame = reports.signal("a", navigation);
  expect(captured).toBeFunction();
  captured!(true);
  await frame;
  const submission = reports.submit();
  expect(submitted).toBe(false);
  upload.resolve(new Response());
  await submission;
  expect(submitted).toBe(true);
});

test("failed submission resumes monitoring on the same attempt", async () => {
  const requests: string[] = [];
  const api = new ExamApi(async ({ kind }) => {
    requests.push(kind);
    return new Response(null, { status: kind === "submit" ? 503 : 204 });
  });
  const reports = new Reports(api, { events: ["WindowFocus"] }, () => {});
  await expect(reports.submit()).rejects.toMatchObject({ status: 503 });
  reports.signal("a", focus);
  expect(requests).toEqual(["submit", "event"]);
});

test("input and timer signals need their own setting as well as a trigger", async () => {
  const { api, requests } = recorder();
  const input = { kind: "RestrictedInput", input: "Copy", blocked: false } as const;
  const interval = { kind: "Interval" } as const;
  const shots = { ...screenshots, triggers: ["RestrictedInput", "Interval"] } as const;
  const off = new Reports(
    api,
    { events: ["RestrictedInput"], screenshots: { ...shots, triggers: [...shots.triggers] } },
    () => {},
  );
  off.signal("a", input);
  off.signal("a", interval);
  expect(requests).toEqual([]);
  const on = new Reports(
    api,
    {
      events: ["RestrictedInput"],
      restrictedInput: "Detect",
      screenshots: { ...shots, triggers: [...shots.triggers], intervalSeconds: 60 },
    },
    () => {},
  );
  on.signal("a", input);
  on.signal("a", interval);
  await on.submit();
  expect(requests.map((r) => ("event" in r ? `${r.kind}:${r.event.kind}` : r.kind))).toEqual([
    "event:RestrictedInput",
    "screenshot:RestrictedInput",
    "screenshot:Interval",
    "submit",
  ]);
});

test("restricted input is reported once a second and only prevented in block mode", () => {
  for (const block of [false, true]) {
    const target = new EventTarget() as Document;
    const seen: unknown[] = [];
    const stop = watchInput(target, block, (input, blocked) => seen.push([input, blocked]));
    const fire = (type: string, keys = {}) => {
      const event = Object.assign(new Event(type, { cancelable: true }), keys);
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(fire("paste")).toBe(block);
    expect(fire("contextmenu")).toBe(block);
    expect(fire("keydown", { key: "p", ctrlKey: true, metaKey: true })).toBe(block);
    expect(fire("keydown", { key: "p", ctrlKey: true, metaKey: true, repeat: true })).toBe(block);
    expect(fire("beforeinput", { inputType: "insertFromDrop" })).toBe(block);
    expect(fire("beforeinput", { inputType: "insertText" })).toBe(false);
    expect(fire("keydown", { key: "p" })).toBe(false);
    expect(fire("keyup", { key: "PrintScreen" })).toBe(false);
    stop();
    expect(fire("copy")).toBe(false);
    expect(seen).toEqual([
      ["Paste", block],
      ["ContextMenu", block],
      ["Print", block],
      ["PrintScreen", false],
    ]);
  }
});

test("print shortcuts follow the platform", () => {
  const control = { key: "p", ctrlKey: true, metaKey: false };
  const command = { key: "P", ctrlKey: false, metaKey: true };
  expect(restrictedKey(control, false)).toBe("Print");
  expect(restrictedKey(command, false)).toBeUndefined();
  expect(restrictedKey(command, true)).toBe("Print");
  expect(restrictedKey(control, true)).toBeUndefined();
  expect(restrictedKey({ ...control, key: "a" }, false)).toBeUndefined();
});

test("input that cannot be cancelled is not reported as blocked", () => {
  const target = new EventTarget() as Document;
  const seen: unknown[] = [];
  const stop = watchInput(target, true, (input, blocked) => seen.push([input, blocked]));
  target.dispatchEvent(new Event("paste", { cancelable: false }));
  stop();
  expect(seen).toEqual([["Paste", false]]);
});

test("timed screenshots vary around the configured interval", () => {
  expect(jitter(60_000, 0)).toBe(45_000);
  expect(jitter(60_000, 1)).toBe(75_000);
});

describe("window focus", () => {
  function watch(awaySeconds?: number) {
    const seen: (boolean | "still away")[] = [];
    const waits: { ms: number; done: () => void }[] = [];
    const focus = new FocusWatch(
      (focused) => seen.push(focused),
      () => seen.push("still away"),
      (ms) => new Promise((done) => waits.push({ ms, done })),
      awaySeconds,
    );
    const pass = async (ms: number) => {
      const due = waits.filter((wait) => wait.ms === ms);
      waits.splice(0, waits.length, ...waits.filter((wait) => wait.ms !== ms));
      for (const { done } of due) done();
      for (let i = 0; i < 4; i++) await Promise.resolve();
    };
    return { focus, seen, pass, quiet: () => pass(100), away: () => pass(10_000) };
  }

  test("changes are reported at once, and a flap on return only once", async () => {
    const { focus, seen, quiet } = watch();
    focus.change(false);
    expect(seen).toEqual([false]);
    await quiet();
    for (const focused of [true, false, true]) focus.change(focused);
    await quiet();
    expect(seen).toEqual([false, true]);
  });

  test("a change that outlasts the quiet period is still reported", async () => {
    const { focus, seen, quiet } = watch();
    focus.change(true);
    focus.change(false);
    await quiet();
    expect(seen).toEqual([true, false]);
  });

  test("starting away from the exam is reported, unless a newer change arrived first", async () => {
    const away = watch();
    away.focus.begin(false);
    expect(away.seen).toEqual([false]);
    const present = watch();
    present.focus.begin(true);
    present.focus.change(true);
    expect(present.seen).toEqual([]);
    const late = watch();
    late.focus.change(false);
    late.focus.begin(true);
    await late.quiet();
    expect(late.seen).toEqual([false]);
  });

  test("repeats while away and stops on return", async () => {
    const { focus, seen, quiet, away } = watch(10);
    focus.change(false);
    await quiet();
    await away();
    await away();
    expect(seen).toEqual([false, "still away", "still away"]);
    focus.change(true);
    await away();
    expect(seen).toEqual([false, "still away", "still away", true]);
  });

  test("nothing is reported after monitoring ends", async () => {
    const { focus, seen, quiet, away } = watch(10);
    focus.change(false);
    focus.change(true);
    focus.stop();
    await quiet();
    await away();
    expect(seen).toEqual([false]);
  });
});

test("a monitoring feature is reported when it stops and starts, not every time", async () => {
  const sent: unknown[] = [];
  const problems: unknown[] = [];
  // The upload always works; "skipped" is a visit that ended before the capture.
  let capture: "taken" | "skipped" | "failed";
  const api = new ExamApi(async (request) => {
    if (request.kind === "event") sent.push(request.event);
    if (request.kind === "screenshot") {
      if (capture === "failed") return new Response(null, { status: 424 });
      request.captured!(capture === "taken");
    }
    return new Response();
  });
  const reports = new Reports(api, { events: ["MonitoringStatus"], screenshots }, (...problem) =>
    problems.push(problem),
  );
  for (capture of ["taken", "failed", "failed", "skipped", "taken", "taken"] as const) {
    await reports.signal("a", navigation);
    await Bun.sleep(0);
    if (capture === "skipped") expect(sent).toHaveLength(1);
  }
  const event = { kind: "MonitoringStatus", component: "Screenshots", questionId: "a" };
  expect(sent).toMatchObject([
    { ...event, working: false },
    { ...event, working: true },
  ]);
  expect(problems).toEqual([
    ["screenshots", true],
    ["screenshots", false],
  ]);
  reports.status("a", "Camera", true);
  expect(sent).toHaveLength(2);
});

test("displays are news when there are several, one is mirrored, or that changes", () => {
  const changes = new DisplayChanges();
  const one = { count: 1, mirrored: false };
  const two = { count: 2, mirrored: false };
  const checks = [one, two, two, { count: 2, mirrored: true }, one, one];
  expect(checks.map((check) => changes.changed(check))).toEqual([
    false,
    true,
    false,
    true,
    true,
    false,
  ]);
});

test("software is reported when it starts and once it has been gone for two checks", () => {
  const changes = new SoftwareChanges();
  const zoom = { category: "Meeting", app: "Zoom" } as const;
  const obs = { category: "Recording", app: "OBS Studio" } as const;
  const checks = [[zoom], [zoom, obs], [obs], [zoom, obs], [], [], []];
  expect(checks.map((found) => changes.next({ found: [...found], missing: [] }))).toEqual([
    [{ ...zoom, running: true }],
    [{ ...obs, running: true }],
    [],
    [],
    [],
    [
      { ...zoom, running: false },
      { ...obs, running: false },
    ],
    [],
  ]);
});

test("a check that could not look everywhere does not say software stopped", () => {
  const changes = new SoftwareChanges();
  const zoom = { category: "Meeting", app: "Zoom" } as const;
  const obs = { category: "Recording", app: "OBS Studio" } as const;
  changes.next({ found: [zoom, obs], missing: [] });
  const partial = { found: [], missing: ["Meeting" as const] };
  expect([1, 2, 3].flatMap(() => changes.next(partial))).toEqual([{ ...obs, running: false }]);
  const full = { found: [], missing: [] };
  expect([1, 2].map(() => changes.next(full).length)).toEqual([0, 1]);
});

test("a computer that slept is reported once with the missed time", async () => {
  let time = 0;
  const beats: (() => void)[] = [];
  const missed: number[] = [];
  const stop = watchSuspend(
    () => new Promise((beat) => beats.push(beat)),
    (ms) => missed.push(ms),
    () => time,
  );
  for (const elapsed of [5_000, 9_000, 605_000, 5_000]) {
    time += elapsed;
    beats.pop()!();
    await Bun.sleep(0);
  }
  expect(missed).toEqual([600_000]);
  stop();
});

test("repeat captures while away send a screenshot without another event", async () => {
  const { api, requests } = recorder();
  const reports = new Reports(api, { events: ["WindowFocus"], screenshots }, () => {});
  reports.signal("a", focus, true);
  await reports.submit();
  expect(requests.map(({ kind }) => kind)).toEqual(["screenshot", "submit"]);
});
