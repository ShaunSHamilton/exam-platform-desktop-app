import { describe, expect, test } from "bun:test";
import { practiceApi } from "../frontend/practice/service";
import { completion, type Answer, type Progress, type Task } from "../frontend/exam/model";
import { Draft } from "../frontend/exam/draft";
import { ExamApi } from "../frontend/exam/api";

const assets = async (path: string) => new Response(Bun.file(`public${path}`));
const signal = new AbortController().signal;

test("navigation reads metadata, then only the requested question; answers survive a revisit", async () => {
  const paths: string[] = [];
  const api = practiceApi((path) => {
    paths.push(path);
    return assets(path);
  });
  await api.paper();
  await api.question("writing");
  const answer: Answer = { kind: "text", values: ["My favourite place."] };
  await api.save("writing", answer);
  await api.question("ordering");
  expect((await api.question("writing")).progress.answer).toEqual(answer);
  expect(paths).toEqual([
    "/practice/paper.json",
    "/practice/questions/writing.json",
    "/practice/questions/ordering.json",
    "/practice/questions/writing.json",
  ]);
  expect((await api.paper()).statuses).toEqual({ writing: "answered" });
  await expect(api.save("writing", { kind: "text", values: ["1", "2"] })).rejects.toMatchObject({
    status: 409,
  });
  await expect(api.question("../missing")).rejects.toMatchObject({ status: 404 });
  await api.submit();
  await expect(api.question("writing")).rejects.toMatchObject({ status: 409 });
});

test("every practice item has a distinct ID, matching fields and packaged media", async () => {
  const api = practiceApi(assets);
  const ids = (await api.paper()).sections.flatMap((s) => s.ids);
  expect(new Set(ids).size).toBe(68);
  expect(ids.length).toBe(68);
  const kinds = new Set<string>();
  for (const id of ids) {
    const { item, progress } = await api.question(id);
    expect(item.id).toBe(id);
    expect(item.prompt.length).toBeGreaterThan(0);
    const { task } = item;
    expect(completion(task, progress)).toBe("empty");
    kinds.add(task.kind);
    if (task.kind === "gaps") {
      for (const line of task.lines)
        expect(line.text.split("___").length).toBe(line.gaps.length + 1);
    }
    if (task.kind === "speak") {
      expect(task.turns.length).toBeGreaterThan(0);
      for (const turn of task.turns)
        expect(turn.answerSeconds ?? turn.targetSeconds).toBeGreaterThan(0);
    }
    for (const [, path] of JSON.stringify(item).matchAll(/"src":"([^"]+)"/g)) {
      expect(Bun.file(`public${path}`).size).toBeGreaterThan(0);
    }
  }
  expect([...kinds].sort()).toEqual([
    "choice",
    "fields",
    "gaps",
    "match",
    "order",
    "speak",
    "write",
  ]);
});

test("reading deadlines are not reset on revisit", async () => {
  const api = practiceApi(assets);
  await api.paper();
  for (const id of ["passage-reconstruction", "respond-using-information"]) {
    const first = (await api.question(id)).progress.readUntil!;
    expect(first).toBeGreaterThan(performance.now());
    await expect(api.save(id, { kind: "text", values: ["early"] })).rejects.toMatchObject({
      status: 409,
    });
    await Bun.sleep(50);
    const next = (await api.question(id)).progress.readUntil!;
    expect(Math.abs(next - first)).toBeLessThan(25);
  }
});

test("missing and malformed play counts are rejected", async () => {
  for (const value of [undefined, "", "many", "-1", "1.5"]) {
    const api = new ExamApi(
      async () =>
        new Response("audio", { headers: value === undefined ? {} : { "Plays-Remaining": value } }),
    );
    await expect(api.play("id", "clip", signal)).rejects.toMatchObject({ status: 502 });
  }
});

test("a failed download does not spend a play; grants are per clip and persist", async () => {
  let offline = true;
  const api = practiceApi((path) =>
    offline && path.endsWith(".mp3")
      ? Promise.resolve(new Response(null, { status: 500 }))
      : assets(path),
  );
  await api.paper();
  const id = "dictation";
  await api.question(id);
  const play = () => api.play(id, "/practice/audio/rain.mp3", signal);
  await expect(play()).rejects.toMatchObject({ status: 500 });
  offline = false;
  expect((await play()).remaining).toBe(1);
  await api.question("writing");
  expect((await api.question(id)).progress.plays).toEqual({ "/practice/audio/rain.mp3": 1 });
  const attempts = await Promise.allSettled([play(), play()]);
  expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
  await expect(play()).rejects.toMatchObject({ status: 409 });
  expect((await api.play(id, "/practice/audio/jacket.mp3", signal)).remaining).toBe(1);
});

test("recordings are one take, in order, and scoped to one practice session", async () => {
  const api = practiceApi(assets);
  await api.paper();
  const take = new Blob(["audio"], { type: "audio/webm" });
  const id = "interview";
  await api.question(id);
  await expect(api.record(id, 1, take)).rejects.toMatchObject({ status: 409 });
  await expect(api.record(id, 0, new Blob())).rejects.toMatchObject({ status: 409 });
  await api.record(id, 0, take);
  await expect(api.record(id, 0, take)).rejects.toMatchObject({ status: 409 });
  await api.question("writing");
  await expect(api.record("writing", 0, take)).rejects.toMatchObject({ status: 409 });
  const { item, progress } = await api.question(id);
  expect(completion(item.task, progress)).toBe("partial");
  expect(await (await api.recording(id, 0, signal)).text()).toBe("audio");
  await api.pass(id, 1);
  await expect(api.record(id, 2, take)).rejects.toMatchObject({ status: 409 });
  await api.submit();
  await expect(api.recording(id, 0, signal)).rejects.toMatchObject({ status: 409 });
  const next = practiceApi(assets);
  await next.paper();
  expect((await next.question(id)).progress.takes).toEqual([]);
});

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
