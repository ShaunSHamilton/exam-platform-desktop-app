import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ExamApi } from "../frontend/exam/api";
import { captureTurn, type Phase } from "../frontend/exam/media/capture";
import { MediaContext, type CaptureState } from "../frontend/exam/media/player";
import type { Question } from "../frontend/exam/model";
import { QuestionBody } from "../frontend/exam/questions/question";

function render(item: Question, captureState: CaptureState) {
  return renderToStaticMarkup(
    <MediaContext.Provider
      value={{
        api: new ExamApi(vi.fn()),
        id: item.id,
        active: null,
        activate: vi.fn(),
        captureState,
        capture: vi.fn(),
        expired: false,
        progress: { plays: {}, takes: [] },
        spend: vi.fn(),
        settle: vi.fn(),
      }}
    >
      <QuestionBody item={item} onAnswer={vi.fn()} />
    </MediaContext.Provider>,
  );
}

test("a read-aloud passage stays hidden until preparation begins", () => {
  const text = "I have a red bike.";
  const item: Question = {
    id: "bike",
    prompt: "Read aloud.",
    sources: [{ text }],
    task: { kind: "speak", turns: [{ preparationSeconds: 20, answerSeconds: 20 }] },
  };
  expect(render(item, "idle")).not.toContain(text);
  expect(render(item, "requesting")).not.toContain(text);
  expect(render(item, "active")).toContain(text);
});

test("an interview scenario is visible before beginning the first turn", () => {
  const item: Question = {
    id: "interview",
    prompt: "Listen and answer.",
    sources: [{ text: "Your weekend" }],
    task: {
      kind: "speak",
      turns: [{ audio: { src: "q.mp3", plays: 1 }, answerSeconds: 15 }, { answerSeconds: 15 }],
    },
  };
  expect(render(item, "idle")).toContain("Your weekend");
});

describe("microphone countdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getAudioTracks: () => [], getTracks: () => [] }) },
    });
    class Recorder {
      static isTypeSupported = () => false;
      state = "inactive";
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable({ data: new Blob(["voice"]) });
        this.onstop();
      }
    }
    Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: Recorder });
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "mediaDevices");
    Reflect.deleteProperty(globalThis, "MediaRecorder");
  });

  test("every turn warns, even when preparation is omitted or zero", async () => {
    for (const preparationSeconds of [5, undefined, 0]) {
      const phases: string[] = [];
      const recording = captureTurn(
        { preparationSeconds, answerSeconds: 1 },
        new AbortController().signal,
        (phase) => phases.push(phase.kind),
      );
      await Promise.resolve();
      vi.advanceTimersByTime((preparationSeconds || 3) * 1000 - 1);
      expect(phases).toEqual(["preparing"]);
      vi.advanceTimersByTime(1);
      expect(phases).toEqual(["preparing", "recording"]);
      vi.advanceTimersByTime(1000);
      await recording;
    }
  });

  test("starting early records once and gives the full answer time from that click", async () => {
    const phases: Phase[] = [];
    const recording = captureTurn(
      { preparationSeconds: 5, answerSeconds: 10 },
      new AbortController().signal,
      (phase) => phases.push(phase),
    );
    await Promise.resolve();
    const prep = phases[0];
    if (prep?.kind !== "preparing") throw new Error("Expected preparation");
    vi.advanceTimersByTime(1000);
    prep.start();
    prep.start();
    expect(phases[1]).toMatchObject({ kind: "recording", until: performance.now() + 10000 });
    vi.advanceTimersByTime(10000);
    expect(phases).toHaveLength(2);
    const answer = await recording;
    expect(await answer.text()).toBe("voice");
  });
});
