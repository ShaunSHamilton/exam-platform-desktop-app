import type { Answer } from "./model";

export type SaveState = "pending" | "saved" | "failed";

export class Draft {
  private saved?: Answer;
  private pending?: Answer;
  private writing?: Promise<boolean>;
  private timeout?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly save: (answer: Answer) => Promise<void>,
    private readonly report: (state: SaveState) => void,
  ) {}

  change(answer: Answer) {
    this.pending = answer;
    this.report("pending");
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => void this.flush(), 500);
  }

  discard(initial?: Answer) {
    clearTimeout(this.timeout);
    this.pending = undefined;
    return this.saved ?? initial;
  }

  async flush(): Promise<boolean> {
    clearTimeout(this.timeout);
    if (this.writing) return this.writing;
    if (!this.pending) return true;
    this.writing = this.drain();
    return this.writing;
  }

  private async drain() {
    try {
      while (this.pending) {
        const answer = this.pending;
        this.pending = undefined;
        try {
          await this.save(answer);
          this.saved = answer;
        } catch {
          this.pending ??= answer;
          this.report("failed");
          return false;
        }
      }
      this.report("saved");
      return true;
    } finally {
      this.writing = undefined;
    }
  }
}
