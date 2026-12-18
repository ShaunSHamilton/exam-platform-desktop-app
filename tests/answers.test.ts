import { describe, expect, test } from "bun:test";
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
