import { describe, expect, test } from "bun:test";
import { ExamApi, type ExamRequest } from "../frontend/exam/api";
import type { ProctorSignal } from "../frontend/exam/model";
import { FacePresence } from "../frontend/exam/proctoring/face";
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

test("face loss requires a prior sighting and sustained absence; recovery rearms it", () => {
  const presence = new FacePresence();
  const { api, requests } = recorder();
  const reports = new Reports(api, { faceDetection: true, screenshots }, () => {});
  const samples = [
    false,
    false,
    false,
    true,
    false,
    true,
    false,
    false,
    false,
    false,
    true,
    false,
    false,
    false,
  ];
  const losses: number[] = [];
  samples.forEach((present, i) => {
    if (presence.sample(present)) {
      losses.push(i);
      reports.signal("q", { kind: "FaceLost" });
    }
  });
  expect(losses).toEqual([8, 13]);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    kind: "screenshot",
    event: { kind: "FaceLost", questionId: "q" },
  });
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
