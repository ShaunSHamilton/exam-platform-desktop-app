import { afterEach, describe, expect, test, vi } from "bun:test";
import { ExamApi, type ExamRequest } from "../frontend/exam/api";
import type { ProctorSignal } from "../frontend/exam/model";
import { FacePresence } from "../frontend/exam/proctoring/face";
import { FocusWatch } from "../frontend/exam/proctoring/focus";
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
  let captured: (() => void) | undefined;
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
  captured!();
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
  afterEach(() => vi.useRealTimers());

  function watch(awaySeconds?: number) {
    vi.useFakeTimers();
    const seen: (boolean | "still away")[] = [];
    const waits: { ms: number; done: () => void }[] = [];
    const focus = new FocusWatch(
      (focused) => seen.push(focused),
      () => seen.push("still away"),
      (ms) => new Promise((done) => waits.push({ ms, done })),
      awaySeconds,
    );
    const tick = async () => {
      waits.pop()!.done();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { focus, seen, waits, tick };
  }

  test("changes are reported at once, and a flap on return only once", () => {
    const { focus, seen } = watch();
    focus.change(false);
    expect(seen).toEqual([false]);
    vi.advanceTimersByTime(3000);
    for (const focused of [true, false, true]) focus.change(focused);
    vi.advanceTimersByTime(3000);
    expect(seen).toEqual([false, true]);
    focus.stop();
  });

  test("a change that outlasts the quiet period is still reported", () => {
    const { focus, seen } = watch();
    focus.change(true);
    focus.change(false);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([true, false]);
    focus.stop();
  });

  test("starting away from the exam is reported, unless a newer change arrived first", () => {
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
    vi.advanceTimersByTime(3000);
    expect(late.seen).toEqual([false]);
    for (const { focus } of [away, present, late]) focus.stop();
  });

  test("repeats while away and stops on return or when monitoring ends", async () => {
    const { focus, seen, waits, tick } = watch(10);
    focus.change(false);
    expect(waits.map(({ ms }) => ms)).toEqual([10_000]);
    await tick();
    await tick();
    expect(seen).toEqual([false, "still away", "still away"]);
    vi.advanceTimersByTime(100);
    focus.change(true);
    await tick();
    expect(seen).toEqual([false, "still away", "still away", true]);
    vi.advanceTimersByTime(100);
    focus.change(false);
    focus.stop();
    await tick();
    expect(seen).toEqual([false, "still away", "still away", true, false]);
  });
});

test("repeat captures while away send a screenshot without another event", async () => {
  const { api, requests } = recorder();
  const reports = new Reports(api, { events: ["WindowFocus"], screenshots }, () => {});
  reports.signal("a", focus, true);
  await reports.submit();
  expect(requests.map(({ kind }) => kind)).toEqual(["screenshot", "submit"]);
});
