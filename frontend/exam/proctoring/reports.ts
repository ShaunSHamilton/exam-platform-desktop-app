import type { ExamApi } from "../api";
import type { Proctoring, ProctorSignal } from "../model";

type Trigger = ProctorSignal["kind"];

function detects(config: Proctoring, trigger: Trigger) {
  switch (trigger) {
    case "FaceLost":
      return config.faceDetection === true;
    case "RestrictedInput":
      return config.restrictedInput !== undefined;
    case "Interval":
      return config.screenshots?.intervalSeconds !== undefined;
    default:
      return true;
  }
}

export function takesScreenshot(config: Proctoring, trigger: Trigger) {
  return detects(config, trigger) && config.screenshots?.triggers.includes(trigger) === true;
}

export function sendsEvent(config: Proctoring, trigger: Trigger) {
  return (
    trigger !== "Interval" && detects(config, trigger) && config.events?.includes(trigger) === true
  );
}

export function watches(config: Proctoring, trigger: Trigger) {
  return sendsEvent(config, trigger) || takesScreenshot(config, trigger);
}

export class Reports {
  private pending = new Set<Promise<void>>();
  private finishing = false;

  constructor(
    private readonly api: ExamApi,
    readonly config: Proctoring,
    private readonly failed: () => void,
  ) {}

  signal(questionId: string, signal: ProctorSignal, screenshotOnly = false) {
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
    if (!screenshotOnly && sendsEvent(this.config, signal.kind)) send("event");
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
