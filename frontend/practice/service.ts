import { ExamApi } from "../exam/api";
import {
  completion,
  fieldCount,
  type Answer,
  type Paper,
  type Progress,
  type Question,
  type Task,
  type Completion,
} from "../exam/model";

function clips({ sources, task }: Question, part: number) {
  const rows =
    task.kind === "fields"
      ? task.fields
      : task.kind === "choice" || task.kind === "match"
        ? task.rows
        : task.kind === "speak"
          ? task.turns.slice(part, part + 1)
          : [];
  return [...(sources ?? []), ...rows].map((row) => row.audio);
}

function accepts(task: Task, answer: Answer) {
  switch (task.kind) {
    case "speak":
      return false;
    case "order":
      return (
        answer.kind === "order" &&
        answer.order.length === task.items.length &&
        task.items.every((_, i) => answer.order.includes(i))
      );
    case "choice":
    case "match":
      return (
        answer.kind === "choice" &&
        answer.choices.every((selected, i) => {
          const row = task.rows[i];
          if (!row) return false;
          const options = task.kind === "match" ? task.options : task.rows[i]!.options;
          return (
            (selected.length <= 1 || (task.kind === "choice" && task.rows[i]!.multiple)) &&
            selected.every((j) => Number.isInteger(j) && options[j] !== undefined)
          );
        })
      );
    case "gaps": {
      if (answer.kind !== "text") return false;
      const gaps = task.lines.flatMap((line) => line.gaps);
      return answer.values.every((text, i) => {
        const gap = gaps[i];
        return (
          gap &&
          typeof text === "string" &&
          (!text || !gap.options || gap.options.includes(text)) &&
          (!gap.letters || text.length <= gap.letters)
        );
      });
    }
    default:
      return (
        answer.kind === "text" &&
        answer.values.length <= fieldCount(task) &&
        answer.values.every((v) => typeof v === "string")
      );
  }
}

const conflict = () => new Response(null, { status: 409 });

type Assets = (path: string, init: RequestInit) => Promise<Response>;

export function practiceApi(assets: Assets = fetch) {
  const progress = new Map<string, Progress>();
  const recordings = new Map<string, Blob>();
  const statuses: Record<string, Completion> = {};
  let submitted = false;
  let paper: Paper | undefined;
  let current: Question | undefined;

  return new ExamApi(async (request, signal) => {
    if (submitted) return conflict();
    if (request.kind === "paper") {
      const res = await assets("/practice/paper.json", { signal });
      if (!res.ok) return res;
      const metadata: Paper = await res.json();
      const labels = Object.fromEntries(
        metadata.sections.flatMap((section) =>
          section.ids.map((id) => [id, id.replaceAll("-", " ")]),
        ),
      );
      paper = { ...metadata, statuses, labels };
      return Response.json(paper);
    }
    if (request.kind === "submit") {
      submitted = true;
      current = undefined;
      progress.clear();
      recordings.clear();
      return new Response();
    }
    if (request.kind === "event" || request.kind === "screenshot") return new Response();
    const { id } = request;
    if (!id || !paper?.sections.some((s) => s.ids.includes(id))) {
      return new Response(null, { status: 404 });
    }
    if (request.kind === "question") {
      const res = await assets(`/practice/questions/${encodeURIComponent(id)}.json`, { signal });
      if (!res.ok) return res;
      const item: Question = await res.json();
      signal?.throwIfAborted();
      if (item.id !== id || submitted) return conflict();
      current = item;
      const state: Progress = progress.get(id) ?? { takes: [], plays: {} };
      const seconds =
        item.task.kind === "write"
          ? item.task.readSeconds
          : item.task.kind === "speak"
            ? item.task.readingSeconds
            : undefined;
      if (seconds) state.readUntil ??= performance.now() + seconds * 1000;
      progress.set(id, state);
      const { readUntil, ...saved } = state;
      const readMs =
        readUntil === undefined ? undefined : Math.max(0, readUntil - performance.now());
      return Response.json({ item, progress: saved, readMs });
    }
    const state = progress.get(id);
    if (!state || current?.id !== id || (state.readUntil && state.readUntil > performance.now()))
      return conflict();
    const { task } = current;
    if (request.kind === "save") {
      if (!accepts(task, request.answer)) return conflict();
      state.answer = request.answer;
    } else if (request.kind === "play") {
      const { src } = request;
      const clip = clips(current, state.takes.length).find((clip) => clip?.src === src);
      if (!clip) return conflict();
      const res = await assets(clip.src, { signal });
      if (!res.ok) return res;
      const audio = await res.blob();
      signal?.throwIfAborted();
      const remaining = clip.plays - (state.plays[src] ?? 0);
      if (submitted || !audio.size || remaining <= 0) return conflict();
      state.plays[src] = clip.plays - remaining + 1;
      return new Response(audio, { headers: { "Plays-Remaining": String(remaining - 1) } });
    } else {
      const key = `${id}:${request.part}`;
      if (request.kind === "recording") {
        const recording = recordings.get(key);
        return recording ? new Response(recording) : conflict();
      }
      if (task.kind !== "speak" || request.part !== state.takes.length || !task.turns[request.part])
        return conflict();
      if (request.kind === "record") {
        if (!request.blob.size) return conflict();
        recordings.set(key, request.blob);
        state.takes.push("recorded");
      } else {
        state.takes.push("passed");
      }
    }
    statuses[id] = completion(task, state);
    return new Response();
  });
}
