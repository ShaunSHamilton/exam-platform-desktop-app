import type { Answer, Delivery, Paper } from "./model";

export type Transport = (path: string, init: RequestInit) => Promise<Response>;

export class ExamError extends Error {
  constructor(readonly status: number) {
    super(`Exam request failed (${status})`);
  }
}

export class ExamApi {
  constructor(private readonly request: Transport) {}

  private async send(path: string, init: RequestInit = {}) {
    const response = await this.request(path, init);
    if (!response.ok) throw new ExamError(response.status);
    return response;
  }

  async paper(): Promise<Paper> {
    return (await this.send("/paper")).json();
  }

  async question(id: string, signal?: AbortSignal): Promise<Delivery> {
    const res = await this.send(`/questions/${encodeURIComponent(id)}`, { signal });
    const { item, progress, readMs }: Delivery & { readMs?: number } = await res.json();
    if (readMs !== undefined) progress.readUntil = performance.now() + readMs;
    return { item, progress };
  }

  async save(id: string, answer: Answer) {
    await this.send(`/questions/${encodeURIComponent(id)}/answer`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(answer),
    });
  }

  async play(id: string, src: string, signal: AbortSignal) {
    const res = await this.send(`/questions/${encodeURIComponent(id)}/plays`, {
      method: "POST",
      body: src,
      signal,
    });
    const count = res.headers.get("Plays-Remaining");
    if (!count || !/^\d+$/.test(count) || !Number.isSafeInteger(Number(count)))
      throw new ExamError(502);
    return { audio: await res.blob(), remaining: Number(count) };
  }

  async record(id: string, part: number, blob: Blob) {
    await this.send(`/questions/${encodeURIComponent(id)}/recordings/${part}`, {
      method: "PUT",
      headers: { "Content-Type": blob.type },
      body: blob,
    });
  }

  async recording(id: string, part: number, signal: AbortSignal) {
    return (
      await this.send(`/questions/${encodeURIComponent(id)}/recordings/${part}`, { signal })
    ).blob();
  }

  async pass(id: string, part: number) {
    await this.send(`/questions/${encodeURIComponent(id)}/pass/${part}`, { method: "POST" });
  }

  async submit() {
    await this.send("/submission", { method: "POST" });
  }
}
