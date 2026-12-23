import { describe, expect, test, vi } from "bun:test";
import { ExamError } from "../frontend/exam/api";
import { Draft } from "../frontend/exam/draft";
import { completion, type Answer, type Progress, type Task } from "../frontend/exam/model";

test("cleared and partial answers are not counted as complete", () => {
  const task: Task = { kind: "fields", fields: [{ label: "1" }, { label: "2" }] };
  function status(...values: string[]) {
    const progress: Progress = { plays: {}, takes: [], answer: { kind: "text", values } };
    return completion(task, progress);
  }
  expect(status(" ", "")).toBe("empty");
  expect(status("", "word")).toBe("partial");
  expect(status("first", "second")).toBe("answered");
});

describe("save before leaving", () => {
  const first: Answer = { kind: "text", values: ["first"] };
  const last: Answer = { kind: "text", values: ["last"] };
  test("discarding failed edits restores the last saved answer and cancels retries", async () => {
    const sent: Answer[] = [];
    const draft = new Draft(
      async (answer) => {
        sent.push(answer);
        if (answer === last) throw new Error();
      },
      () => {},
    );
    draft.change(first);
    await draft.flush();
    draft.change(last);
    expect(await draft.flush()).toBe(false);
    expect(draft.discard()).toEqual(first);
    expect(await draft.flush()).toBe(true);
    expect(sent).toEqual([first, last]);
  });
  test("an outage retries the newest edit by itself; a refusal does not", async () => {
    vi.useFakeTimers();
    try {
      for (const [status, tries] of [
        [0, 3],
        [403, 1],
        [429, 1],
      ] as const) {
        const sent: Answer[] = [];
        const states: string[] = [];
        const draft = new Draft(
          async (answer) => {
            sent.push(answer);
            if (sent.length < 3) throw new ExamError(status);
          },
          (state) => states.push(state),
        );
        draft.change(last);
        for (let i = 0; i < 20; i++) {
          vi.advanceTimersByTime(1000);
          for (let j = 0; j < 8; j++) await Promise.resolve();
        }
        draft.reconnect();
        expect(sent).toHaveLength(tries);
        expect(states.at(-1)).toBe(status === 0 ? "saved" : "failed");
      }
    } finally {
      vi.useRealTimers();
    }
  });
  test("leaving the page sends once more but never retries into a later attempt", async () => {
    vi.useFakeTimers();
    try {
      const sent: Answer[] = [];
      const draft = new Draft(
        async (answer) => {
          sent.push(answer);
          throw new ExamError(0);
        },
        () => {},
      );
      draft.change(last);
      expect(await draft.flush()).toBe(false);
      draft.close();
      for (let i = 0; i < 60; i++) {
        vi.advanceTimersByTime(1000);
        for (let j = 0; j < 8; j++) await Promise.resolve();
      }
      expect(sent).toEqual([last, last]);
    } finally {
      vi.useRealTimers();
    }
  });
  test("a retry in flight is pending, so the answer cannot be discarded under it", async () => {
    const gate = Promise.withResolvers<void>();
    const states: string[] = [];
    let tries = 0;
    const draft = new Draft(
      async () => {
        if (++tries === 1) throw new ExamError(0);
        await gate.promise;
      },
      (state) => states.push(state),
    );
    draft.change(last);
    await draft.flush();
    expect(states.at(-1)).toBe("failed");
    draft.reconnect();
    expect(states.at(-1)).toBe("pending");
    gate.resolve();
    expect(await draft.flush()).toBe(true);
    expect(states.at(-1)).toBe("saved");
  });
  test("serializes edits made during an outstanding save", async () => {
    const gate = Promise.withResolvers<void>();
    const sent: Answer[] = [];
    const draft = new Draft(
      async (answer) => {
        sent.push(answer);
        await gate.promise;
      },
      () => {},
    );
    draft.change(first);
    const saving = draft.flush();
    draft.change(last);
    const moving = draft.flush();
    expect(sent).toEqual([first]);
    gate.resolve();
    expect(await saving).toBe(true);
    expect(await moving).toBe(true);
    expect(sent).toEqual([first, last]);
  });
  test("a rejected save blocks the move and retry preserves the newest edit", async () => {
    const sent: Answer[] = [];
    const draft = new Draft(
      async (answer) => {
        sent.push(answer);
        if (answer === first) throw new Error();
      },
      () => {},
    );
    draft.change(first);
    const saving = draft.flush();
    draft.change(last);
    expect(await saving).toBe(false);
    expect(await draft.flush()).toBe(true);
    expect(sent).toEqual([first, last]);
  });
});
