const quietMs = 100;

export class FocusWatch {
  private current?: boolean;
  private reported?: boolean;
  private quiet?: ReturnType<typeof setTimeout>;
  private away?: ReturnType<typeof setInterval>;

  constructor(
    private readonly report: (focused: boolean) => void,
    private readonly stillAway: () => void,
    private readonly awaySeconds?: number,
  ) {}

  change(focused: boolean) {
    this.current = focused;
    if (!this.quiet) this.settle();
  }

  stop() {
    clearTimeout(this.quiet);
    clearInterval(this.away);
  }

  private settle() {
    this.quiet = undefined;
    if (this.current === undefined || this.current === this.reported) return;
    this.reported = this.current;
    this.report(this.current);
    clearInterval(this.away);
    if (!this.current && this.awaySeconds) {
      this.away = setInterval(this.stillAway, this.awaySeconds * 1000);
    }
    this.quiet = setTimeout(() => this.settle(), quietMs);
  }
}
