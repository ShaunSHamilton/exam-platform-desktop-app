import type { ExamApi } from "../api";
import type { Proctoring, ProctorSignal } from "../model";

type Trigger = ProctorSignal["kind"];

export function takesScreenshot(config: Proctoring, trigger: Trigger) {
  return (
    (trigger !== "FaceLost" || config.faceDetection === true) &&
    config.screenshots?.triggers.includes(trigger) === true
  );
}

export class Reports {
  private pending = new Set<Promise<void>>();
  private finishing = false;

  constructor(
    private readonly api: ExamApi,
    readonly config: Proctoring,
    private readonly failed: () => void,
  ) {}

  signal(questionId: string, signal: ProctorSignal) {
    if (this.finishing) return;
    const event = { questionId, at: Date.now(), ...signal };
    const send = (kind: "event" | "screenshot", captured?: () => void) => {
      if (this.pending.size >= 12) {
        captured?.();
        return this.failed();
      }
      const work = this.api
        .report(kind, event, captured)
        .catch(this.failed)
        .finally(() => {
          captured?.();
          this.pending.delete(work);
        });
      this.pending.add(work);
    };
    if (
      (signal.kind === "WindowFocus" || signal.kind === "QuestionNavigation") &&
      this.config.events?.includes(signal.kind)
    )
      send("event");
    if (takesScreenshot(this.config, signal.kind)) {
      if (signal.kind === "QuestionSubmission" || signal.kind === "QuestionNavigation") {
        return new Promise<void>((captured) => send("screenshot", captured));
      }
      send("screenshot");
    }
  }

  async submit() {
    this.finishing = true;
    try {
      await Promise.all(this.pending);
      await this.api.submit();
    } catch (error) {
      this.finishing = false;
      throw error;
    }
  }
}
