import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useEffectEvent, useState } from "react";
import type { Proctoring, ProctorSignal } from "../model";
import { Camera } from "./camera";
import { Displays } from "./displays";
import { Reports, takesScreenshot } from "./reports";

const labels = {
  WindowFocus: "window focus changes",
  QuestionNavigation: "question navigation",
  QuestionSubmission: "question submissions",
  FaceLost: "loss of face detection",
};
const triggers = Object.keys(labels) as ProctorSignal["kind"][];

export function monitored(config: Proctoring) {
  return Boolean(
    config.events?.length ||
    config.webcam === true ||
    config.faceDetection === true ||
    config.monitors ||
    triggers.some((trigger) => takesScreenshot(config, trigger)),
  );
}

export function ProctorNotice({ config }: { config: Proctoring }) {
  if (!monitored(config)) return null;
  const screenshots = triggers.filter((trigger) => takesScreenshot(config, trigger));
  return (
    <section className="proctor-notice">
      <h1>Exam monitoring</h1>
      <p>The timer and monitoring begin when you start the exam.</p>
      <ul>
        {!!config.events?.length && (
          <li>The exam service receives {config.events.map((kind) => labels[kind]).join(", ")}.</li>
        )}
        {screenshots.length > 0 && (
          <li>
            The exam service receives screenshots of your entire primary display on{" "}
            {screenshots.map((kind) => labels[kind]).join(", ")}. Close private windows and
            notifications. Screenshots can include other apps and the camera preview.
          </li>
        )}
        {config.webcam === true && <li>You’ll see a live camera preview.</li>}
        {config.faceDetection === true && (
          <li>
            Your camera checks for a face on this device, not your identity. No video is uploaded.
          </li>
        )}
        {config.monitors && <li>The app checks how many displays are connected.</li>}
      </ul>
    </section>
  );
}

export function ProctoringControls({
  reports,
  questionId,
}: {
  reports: Reports;
  questionId: string;
}) {
  const { config } = reports;
  const [focusError, setFocusError] = useState(false);
  const watchFocus =
    config.events?.includes("WindowFocus") || takesScreenshot(config, "WindowFocus");
  const onFocus = useEffectEvent((focused: boolean) =>
    reports.signal(questionId, { kind: "WindowFocus", focused }),
  );
  useEffect(() => {
    if (!watchFocus) return;
    let stopped = false;
    let previous: boolean | undefined;
    const listener = getCurrentWindow()
      .onFocusChanged(({ payload }) => {
        if (stopped || payload === previous) return;
        previous = payload;
        onFocus(payload);
      })
      .catch(() => {
        if (!stopped) setFocusError(true);
      });
    return () => {
      stopped = true;
      void listener.then((off) => off?.());
    };
  }, [watchFocus]);

  return (
    <>
      <div className="monitoring">
        <span>Monitoring on</span>
        {focusError && <span role="alert">Could not monitor window focus.</span>}
        {config.monitors && <Displays allowDisable={config.monitors === "AllowDisable"} />}
      </div>
      {(config.webcam === true || config.faceDetection === true) && (
        <Camera
          preview={config.webcam === true}
          detect={config.faceDetection === true}
          onLost={() => reports.signal(questionId, { kind: "FaceLost" })}
        />
      )}
    </>
  );
}
