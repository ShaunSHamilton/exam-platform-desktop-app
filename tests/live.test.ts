import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { liveApi } from "../frontend/exam/live";

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
});

afterEach(() => {
  clearMocks();
  Reflect.deleteProperty(globalThis, "window");
});

test("live exam uses scoped native operations, including one submission", async () => {
  const requests: unknown[] = [];
  const paper = { title: "Live exam", sections: [{ title: "Writing", ids: ["q"] }] };
  const item = { id: "q", prompt: "Write", task: { kind: "write" } };
  mockIPC((command, args) => {
    expect(command).toBe("deliver");
    requests.push(args);
    if (requests.length === 1) return { kind: "json", value: paper };
    if (requests.length === 2)
      return { kind: "json", value: { item, progress: { takes: [], plays: {} }, readMs: 1000 } };
    return { kind: "empty" };
  });
  expect(await liveApi.paper()).toEqual(paper);
  const question = await liveApi.question("q");
  expect(question.item).toEqual(item);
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

test("live delivery errors never fall back to local practice", async () => {
  mockIPC(() => Promise.reject(409));
  await expect(liveApi.paper()).rejects.toMatchObject({ status: 409 });
  await expect(liveApi.question("writing")).rejects.toMatchObject({ status: 409 });
  await expect(liveApi.submit()).rejects.toMatchObject({ status: 409 });
});
