import { ExamError, notCaptured, type ExamApi } from "../api";
import type { Monitor, Proctoring, ProctorSignal } from "../model";

const maxPending = 200;
const captureWaitMs = 2_000;
const finalWaitMs = 10_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Trigger = ProctorSignal["kind"];

function detects(config: Proctoring, trigger: Trigger) {
  switch (trigger) {
    case "FaceLost":
    case "FaceReturned":
      return config.faceDetection === true;
    case "MultipleFaces":
      return config.multipleFaces === true;
    case "VirtualCamera":
      return config.virtualCamera !== undefined;
    case "GazeAway":
    case "GazeReturned":
      return config.gaze !== undefined;
    case "Noise":
    case "NoiseEnded":
      return config.microphone !== undefined;
    case "RestrictedInput":
      return config.restrictedInput !== undefined;
    case "Displays":
      return config.monitors !== undefined;
    case "Software":
      return config.software !== undefined;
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

export type Problem = "lost" | "screenshots";

export class Reports {
  private pending = new Set<Promise<void>>();
  private finishing = false;
  private broken = new Set<Monitor>();

  constructor(
    private readonly api: ExamApi,
    readonly config: Proctoring,
    private readonly problem: (problem: Problem, active: boolean) => void,
  ) {}

  /** Reports a monitoring feature only when it stops or starts working. */
  status(questionId: string, component: Monitor, working: boolean) {
    if (this.broken.has(component) !== working) return;
    if (working) this.broken.delete(component);
    else this.broken.add(component);
    if (component === "Screenshots") this.problem("screenshots", !working);
    void this.signal(questionId, { kind: "MonitoringStatus", component, working });
  }

  signal(questionId: string, signal: ProctorSignal, screenshotOnly = false) {
    if (this.finishing) return;
    const event = { questionId, at: Date.now(), ...signal };
    const send = (kind: "event" | "screenshot", captured?: () => void) => {
      if (this.pending.size >= maxPending) {
        captured?.();
        return this.problem("lost", true);
      }
      const work = this.api
        .report(kind, event, (taken) => {
          if (taken) this.status(questionId, "Screenshots", true);
          captured?.();
        })
        .catch((error: unknown) => {
          if (error instanceof ExamError && error.status === notCaptured) {
            this.status(questionId, "Screenshots", false);
          } else this.problem("lost", true);
        })
        .finally(() => {
          captured?.();
          this.pending.delete(work);
        });
      this.pending.add(work);
    };
    if (!screenshotOnly && sendsEvent(this.config, signal.kind)) send("event");
    if (takesScreenshot(this.config, signal.kind)) {
      if (signal.kind === "QuestionSubmission" || signal.kind === "QuestionNavigation") {
        const captured = new Promise<void>((done) => send("screenshot", done));
        return Promise.race([captured, pause(captureWaitMs)]);
      }
      send("screenshot");
    }
  }

  async submit() {
    this.finishing = true;
    try {
      // During an outage reports can wait longer than the candidate should.
      await Promise.race([Promise.all(this.pending), pause(finalWaitMs)]);
      await this.api.submit();
    } catch (error) {
      this.finishing = false;
      throw error;
    }
  }
}
