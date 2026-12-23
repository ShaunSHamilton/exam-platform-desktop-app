import { expect, test } from "bun:test";
import { captureTurn } from "../frontend/exam/media/capture";
import { holdSound, onSoundUse, soundInUse } from "../frontend/exam/media/sound";

test("listeners hear only of the first hold and the last release", () => {
  const changes: boolean[] = [];
  const off = onSoundUse(() => changes.push(soundInUse()));
  const [first, second] = [holdSound(), holdSound()];
  first();
  first();
  expect(changes).toEqual([true]);
  second();
  expect(changes).toEqual([true, false]);
  off();
  holdSound()();
  expect(changes).toHaveLength(2);
});

test("monitoring lets go of the microphone before an answer is recorded, even if that fails", async () => {
  const order: string[] = [];
  const off = onSoundUse(() => order.push(soundInUse() ? "let go" : "free"));
  const { mediaDevices } = navigator;
  const { MediaRecorder } = globalThis;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        order.push("open");
        throw new Error("no microphone");
      },
    },
  });
  globalThis.MediaRecorder = class {} as typeof MediaRecorder;
  try {
    const turn = { answerSeconds: 5 };
    await expect(captureTurn(turn, new AbortController().signal, () => {})).rejects.toThrow();
  } finally {
    globalThis.MediaRecorder = MediaRecorder;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
    off();
  }
  expect(order).toEqual(["let go", "open", "free"]);
});
