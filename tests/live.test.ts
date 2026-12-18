import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { liveApi } from "../frontend/exam/live";

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { value: { crypto }, configurable: true });
});

afterEach(() => {
  clearMocks();
  Reflect.deleteProperty(globalThis, "window");
});

test("live exam uses scoped native operations, including one submission", async () => {
  const requests: unknown[] = [];
  const paper = { title: "Live exam", sections: [{ title: "Writing", ids: ["q"] }] };
  const item = {
    id: "q",
    prompt: "Write",
    task: { kind: "write", read_seconds: 30, min_words: 5, max_words: 30 },
  };
  mockIPC((command, args) => {
    expect(command).toBe("deliver");
    requests.push(args);
    if (requests.length === 1) return { kind: "json", value: paper };
    if (requests.length === 2)
      return { kind: "json", value: { item, progress: { takes: [], plays: {} }, read_ms: 1000 } };
    return { kind: "empty" };
  });
  expect(await liveApi.paper()).toEqual(paper);
  const question = await liveApi.question("q");
  expect(question.item).toEqual({
    ...item,
    task: { kind: "write", readSeconds: 30, minWords: 5, maxWords: 30 },
  });
  expect(question.progress.readUntil).toBeGreaterThan(performance.now());
  const answer = { kind: "text" as const, values: ["hello"] };
  await liveApi.save("q", answer);
  await liveApi.submit();
  expect(requests).toEqual([
    { operation: { kind: "paper" } },
    { operation: { kind: "question", id: "q" } },
    { operation: { kind: "save", id: "q", answer } },
    { operation: { kind: "submit" } },
  ]);
});

test("live paper maps snake_case fields but preserves Rust variants, IDs and labels", async () => {
  const sections = [{ title: "Section_one", ids: ["q_one"] }];
  const labels = { q_one: "window_focus" };
  const statuses = { q_one: "answered" };
  mockIPC(() => ({
    kind: "json",
    value: {
      sections,
      labels,
      statuses,
      finish_label: "Submit_exam",
      proctoring: {
        events: ["WindowFocus", "QuestionNavigation"],
        face_detection: true,
        monitors: "AllowDisable",
        screenshots: {
          triggers: ["QuestionSubmission", "FaceLost"],
          max_width: 640,
          max_height: 360,
        },
      },
    },
  }));
  expect(await liveApi.paper()).toEqual({
    sections,
    labels,
    statuses,
    finishLabel: "Submit_exam",
    proctoring: {
      events: ["WindowFocus", "QuestionNavigation"],
      faceDetection: true,
      monitors: "AllowDisable",
      screenshots: { triggers: ["QuestionSubmission", "FaceLost"], maxWidth: 640, maxHeight: 360 },
    },
  });
});

test("live question maps nested turn fields but preserves clip sources and play keys", async () => {
  const audio = { src: "clip_one.mp3", plays: 2 };
  const progress = { takes: [], plays: { "clip_one.mp3": 1 } };
  mockIPC(() => ({
    kind: "json",
    value: {
      item: {
        id: "q_one",
        task: {
          kind: "speak",
          reading_seconds: 10,
          turns: [{ audio, preparation_seconds: 2, answer_seconds: 15 }, { target_seconds: 10 }],
        },
      },
      progress,
    },
  }));
  expect(await liveApi.question("q_one")).toEqual({
    item: {
      id: "q_one",
      task: {
        kind: "speak",
        readingSeconds: 10,
        turns: [{ audio, preparationSeconds: 2, answerSeconds: 15 }, { targetSeconds: 10 }],
      },
    },
    progress,
  });
});

test("live audio preserves bytes, MIME type, turn and last play", async () => {
  const bytes = [0, 255, 1];
  const mime = "audio/webm";
  const signal = new AbortController().signal;
  const requests: unknown[] = [];
  mockIPC((_, args) => {
    requests.push(args);
    return { kind: "audio", bytes, mime, remaining: "0" };
  });
  const { audio, remaining } = await liveApi.play("q", "clip", signal);
  expect(remaining).toBe(0);
  expect(audio.type).toBe(mime);
  await liveApi.record("q", 0, audio);
  const recording = await liveApi.recording("q", 0, signal);
  expect(Array.from(await recording.bytes())).toEqual(bytes);
  expect(recording.type).toBe(mime);
  await liveApi.pass("q", 1);
  expect(requests).toEqual([
    { operation: { kind: "play", id: "q", src: "clip" } },
    { operation: { kind: "record", id: "q", part: 0, bytes, mime } },
    { operation: { kind: "recording", id: "q", part: 0 } },
    { operation: { kind: "pass", id: "q", part: 1 } },
  ]);
});

test("missing and malformed play counts are rejected", async () => {
  const signal = new AbortController().signal;
  for (const remaining of [null, "", "many", "-1", "1.5"]) {
    mockIPC(() => ({ kind: "audio", bytes: [1], mime: "audio/webm", remaining }));
    await expect(liveApi.play("id", "clip", signal)).rejects.toMatchObject({ status: 502 });
  }
});

test("proctoring passes only the signal to native delivery, not image data", async () => {
  const event = {
    kind: "QuestionNavigation" as const,
    questionId: "q1",
    toQuestionId: "q2",
    at: 123,
  };
  const requests: unknown[] = [];
  let captured = false;
  mockIPC((command, args) => {
    expect(command).toBe("deliver");
    const { operation, captured } = args as {
      operation: unknown;
      captured?: { onmessage: () => void };
    };
    requests.push(operation);
    captured?.onmessage();
    return { kind: "empty" };
  });
  await liveApi.report("event", event);
  await liveApi.report("screenshot", event, () => {
    captured = true;
  });
  expect(captured).toBe(true);
  expect(requests).toEqual([
    { kind: "event", event },
    { kind: "screenshot", event },
  ]);
});

test("exam requests propagate conflicts and service outages", async () => {
  for (const status of [409, 503]) {
    mockIPC(() => Promise.reject(status));
    await expect(liveApi.paper()).rejects.toMatchObject({ status });
    await expect(liveApi.question("writing")).rejects.toMatchObject({ status });
    await expect(liveApi.submit()).rejects.toMatchObject({ status });
  }
});
