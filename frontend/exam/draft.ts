import { transient } from "./api";
import type { Answer } from "./model";

export type SaveState = "pending" | "saved" | "failed";

export class Draft {
  private saved?: Answer;
  private pending?: Answer;
  private writing?: Promise<boolean>;
  private timeout?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private open = true;
  private retryable = false;

  constructor(
    private readonly save: (answer: Answer) => Promise<void>,
    private readonly report: (state: SaveState) => void,
  ) {}

  /** Later retries could reach another attempt, so nothing is retried after the page is left. */
  close() {
    this.open = false;
    void this.flush();
  }

  reopen() {
    this.open = true;
  }

  /** Saves again after an outage, but not when the service refused the answer. */
  reconnect() {
    if (this.retryable) void this.flush();
  }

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
    this.report("pending");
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
          this.failures = 0;
        } catch (error) {
          this.pending ??= answer;
          this.report("failed");
          this.retryable = transient(error);
          if (this.open && this.retryable) {
            const delay = Math.min(2000 * 2 ** this.failures++, 30_000);
            clearTimeout(this.timeout);
            this.timeout = setTimeout(() => void this.flush(), delay);
          }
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
