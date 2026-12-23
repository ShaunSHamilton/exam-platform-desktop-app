import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";

const calls: string[] = [];
const pending: (() => void)[] = [];
let slow = false;
void mock.module("../frontend/exam/proctoring/tap.js?url&no-inline", () => ({ default: "tap.js" }));
const { listen } = await import("../frontend/exam/proctoring/listen");

type Node = {
  port: { onmessage?: (event: { data: { samples: Int16Array; at: number } }) => void };
  connect(): void;
};
const nodes: Node[] = [];
let stopped = 0;
const { AudioContext, AudioWorkletNode, setInterval } = globalThis;
const { mediaDevices } = navigator;
let tick = () => {};

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { value: { crypto }, configurable: true });
  mockIPC(async (command) => {
    calls.push(command);
    if (slow) await new Promise<void>((done) => pending.push(done));
    return { voiceMs: 0, level: -60, silent: false };
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({
        getTracks: () => [{ stop: () => stopped++ }],
        getAudioTracks: () => [new EventTarget()],
      }),
    },
  });
  Object.assign(globalThis, {
    AudioContext: class {
      sampleRate = 16_000;
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource = () => ({ connect() {} });
      resume = async () => {};
      close = async () => {};
    },
    AudioWorkletNode: class implements Node {
      port = {};
      constructor() {
        nodes.push(this);
      }
      connect() {}
    },
    setInterval: (run: () => void) => {
      tick = run;
      return 0;
    },
  });
});

afterEach(() => {
  clearMocks();
  Reflect.deleteProperty(globalThis, "window");
  Object.assign(globalThis, { AudioContext, AudioWorkletNode, setInterval });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
});

const send = (node: Node) =>
  node.port.onmessage?.({ data: { samples: new Int16Array(4096), at: 256 } });
const settle = () => new Promise((done) => setTimeout(done, 5));

test("listening ends when no more sound arrives", async () => {
  let [heard, ended] = [0, 0];
  const controller = new AbortController();
  await listen(
    controller.signal,
    () => heard++,
    () => ended++,
  );
  tick();
  send(nodes.at(-1)!);
  await settle();
  tick();
  expect([heard, ended]).toEqual([1, 0]);
  tick();
  expect(ended).toBe(1);
  controller.abort();
  expect(stopped).toBe(1);
});

test("sound from before a pause is not checked after it", async () => {
  slow = false;
  const first = new AbortController();
  await listen(
    first.signal,
    () => {},
    () => {},
  );
  calls.length = 0;
  slow = true;
  for (let i = 0; i < 3; i++) send(nodes.at(-1)!);
  await settle();
  first.abort();
  const second = listen(
    new AbortController().signal,
    () => {},
    () => {},
  );
  await settle();
  expect(calls).toEqual(["hear"]);
  slow = false;
  pending.splice(0).forEach((done) => done());
  await second;
  expect(calls).toEqual(["hear", "start_listening"]);
});
