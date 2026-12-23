import { repeat, type Wait } from "./wait";

const quietMs = 100;

export class FocusWatch {
  private current?: boolean;
  private reported?: boolean;
  private quiet?: ReturnType<typeof setTimeout>;
  private stopRepeating?: () => void;

  constructor(
    private readonly report: (focused: boolean) => void,
    private readonly stillAway: () => void,
    private readonly wait: Wait,
    private readonly awaySeconds?: number,
  ) {}

  begin(focused: boolean) {
    if (this.current !== undefined) return;
    if (focused) this.current = this.reported = true;
    else this.change(false);
  }

  change(focused: boolean) {
    this.current = focused;
    if (!this.quiet) this.settle();
  }

  stop() {
    clearTimeout(this.quiet);
    this.stopRepeating?.();
  }

  private settle() {
    this.quiet = undefined;
    if (this.current === undefined || this.current === this.reported) return;
    this.reported = this.current;
    this.report(this.current);
    this.stopRepeating?.();
    const { awaySeconds } = this;
    if (!this.current && awaySeconds) {
      this.stopRepeating = repeat(this.wait, () => awaySeconds * 1000, this.stillAway);
    }
    this.quiet = setTimeout(() => this.settle(), quietMs);
  }
}
