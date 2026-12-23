import type { Answer, Delivery, Paper, ProctorEvent } from "./model";

export type ExamRequest =
  | { kind: "paper" }
  | { kind: "question"; id: string }
  | { kind: "save"; id: string; answer: Answer }
  | { kind: "play"; id: string; src: string }
  | { kind: "record"; id: string; part: number; blob: Blob }
  | { kind: "recording"; id: string; part: number }
  | { kind: "pass"; id: string; part: number }
  | { kind: "event"; event: ProctorEvent }
  | { kind: "screenshot"; event: ProctorEvent; captured?: (taken: boolean) => void }
  | { kind: "submit" };

export type Transport = (request: ExamRequest, signal?: AbortSignal) => Promise<Response>;

export class ExamError extends Error {
  constructor(readonly status: number) {
    super(`Exam request failed (${status})`);
  }
}

/** No response arrived at all. */
export const unreachable = 0;
/** The app could not read the screen, so there was nothing to send. */
export const notCaptured = 424;

export function transient(error: unknown) {
  return (
    error instanceof ExamError && [unreachable, 408, 500, 502, 503, 504].includes(error.status)
  );
}

export class ExamApi {
  constructor(private readonly request: Transport) {}

  private async send(request: ExamRequest, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const response = await this.request(request, signal);
    signal?.throwIfAborted();
    if (!response.ok) throw new ExamError(response.status);
    return response;
  }

  async paper(signal?: AbortSignal): Promise<Paper> {
    return (await this.send({ kind: "paper" }, signal)).json();
  }

  async question(id: string, signal?: AbortSignal): Promise<Delivery> {
    const res = await this.send({ kind: "question", id }, signal);
    const { item, progress, readMs }: Delivery & { readMs?: number } = await res.json();
    if (readMs !== undefined) progress.readUntil = performance.now() + readMs;
    return { item, progress };
  }

  async save(id: string, answer: Answer) {
    await this.send({ kind: "save", id, answer });
  }

  async play(id: string, src: string, signal: AbortSignal) {
    const res = await this.send({ kind: "play", id, src }, signal);
    const count = res.headers.get("Plays-Remaining");
    if (!count || !/^\d+$/.test(count) || !Number.isSafeInteger(Number(count)))
      throw new ExamError(502);
    return { audio: await res.blob(), remaining: Number(count) };
  }

  async record(id: string, part: number, blob: Blob) {
    await this.send({ kind: "record", id, part, blob });
  }

  async recording(id: string, part: number, signal: AbortSignal) {
    return (await this.send({ kind: "recording", id, part }, signal)).blob();
  }

  async pass(id: string, part: number) {
    await this.send({ kind: "pass", id, part });
  }

  async report(
    kind: "event" | "screenshot",
    event: ProctorEvent,
    captured?: (taken: boolean) => void,
  ) {
    await this.send(kind === "event" ? { kind, event } : { kind, event, captured });
  }

  async submit() {
    await this.send({ kind: "submit" });
  }
}
