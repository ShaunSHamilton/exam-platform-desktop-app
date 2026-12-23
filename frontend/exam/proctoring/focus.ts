import { repeat, type Wait } from "./wait";

const quietMs = 100;

export class FocusWatch {
  private current?: boolean;
  private reported?: boolean;
  private quiet = false;
  private stopped = false;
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
    this.stopped = true;
    this.stopRepeating?.();
  }

  private settle() {
    this.quiet = false;
    if (this.stopped || this.current === undefined || this.current === this.reported) return;
    this.reported = this.current;
    this.report(this.current);
    this.stopRepeating?.();
    const { awaySeconds } = this;
    if (!this.current && awaySeconds) {
      this.stopRepeating = repeat(this.wait, () => awaySeconds * 1000, this.stillAway);
    }
    this.quiet = true;
    void this.wait(quietMs).then(() => this.settle());
  }
}
