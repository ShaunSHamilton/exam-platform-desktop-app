import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useEffectEvent, useState } from "react";
import type { Proctoring, ProctorSignal, RestrictedInput } from "../model";
import { Camera } from "./camera";
import { Displays } from "./displays";
import { FocusWatch } from "./focus";
import { watchInput } from "./input";
import { nativeWait, repeat } from "./wait";
import { Reports, sendsEvent, takesScreenshot, watches } from "./reports";

const labels: Record<ProctorSignal["kind"], string> = {
  WindowFocus: "window focus changes",
  QuestionNavigation: "question navigation",
  QuestionSubmission: "question submissions",
  FaceLost: "loss of face detection",
  WindowState: "minimizing or restoring the exam window",
  RestrictedInput: "copy, cut, paste, text drop, print, Print Screen or right-click use",
  Interval: "a timer",
};
const triggers = Object.keys(labels) as ProctorSignal["kind"][];

function moments(config: Proctoring) {
  const seconds = config.screenshots?.intervalSeconds;
  return triggers
    .filter((trigger) => takesScreenshot(config, trigger))
    .map((trigger) =>
      trigger === "Interval" ? `a timer, about every ${seconds} seconds` : labels[trigger],
    )
    .join("; ");
}

export function jitter(ms: number, random = Math.random()) {
  return ms * (0.75 + random / 2);
}

export function monitored(config: Proctoring) {
  return Boolean(
    config.events?.length ||
    config.webcam === true ||
    config.faceDetection === true ||
    config.monitors ||
    config.restrictedInput ||
    config.contentProtection === true ||
    triggers.some((trigger) => takesScreenshot(config, trigger)),
  );
}

export function ProctorNotice({ config }: { config: Proctoring }) {
  if (!monitored(config)) return null;
  const screenshots = triggers.some((trigger) => takesScreenshot(config, trigger));
  const events = triggers.filter((trigger) => sendsEvent(config, trigger));
  return (
    <section className="proctor-notice">
      <h1>Exam monitoring</h1>
      <p>The timer and monitoring begin when you start the exam.</p>
      <ul>
        {events.length > 0 && (
          <li>The exam service receives {events.map((kind) => labels[kind]).join("; ")}.</li>
        )}
        {screenshots && (
          <li>
            The exam service receives screenshots of your entire primary display on{" "}
            {moments(config)}.{" "}
            {takesScreenshot(config, "WindowFocus") && (
              <>
                If you switch to another window, the screenshot shows the entire display that window
                is on
                {config.screenshots?.awaySeconds
                  ? ` and repeats every ${config.screenshots.awaySeconds} seconds until you return`
                  : ""}
                .{" "}
              </>
            )}
            Close private windows and notifications. Screenshots can include other apps and the
            camera preview.
          </li>
        )}
        {config.webcam === true && <li>You’ll see a live camera preview.</li>}
        {config.faceDetection === true && (
          <li>
            Your camera checks for a face on this device, not your identity. No video is uploaded.
          </li>
        )}
        {config.monitors && <li>The app checks how many displays are connected.</li>}
        {config.focusedApp === true && watches(config, "WindowFocus") && (
          <li>If you switch to another app, the exam service receives its name.</li>
        )}
        {config.contentProtection === true && (
          <li>
            Where your system supports it, the exam window is hidden from screen recording and
            sharing, except for a moment while a monitoring screenshot is taken. End screen sharing
            before you start.
          </li>
        )}
        {config.restrictedInput === "Block" && (
          <li>
            Copy, cut, paste, text drop, print and the right-click menu are turned off during the
            exam.
          </li>
        )}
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
  const [windowError, setWindowError] = useState(false);
  const watchFocus = watches(config, "WindowFocus");
  const awaySeconds = takesScreenshot(config, "WindowFocus")
    ? config.screenshots?.awaySeconds
    : undefined;
  const onFocus = useEffectEvent((focused: boolean, repeated = false) =>
    reports.signal(questionId, { kind: "WindowFocus", focused }, repeated),
  );
  useEffect(() => {
    if (!watchFocus) return;
    let stopped = false;
    const focus = new FocusWatch(
      (focused) => void onFocus(focused),
      () => void onFocus(false, true),
      nativeWait,
      awaySeconds,
    );
    const appWindow = getCurrentWindow();
    const listener = appWindow
      .onFocusChanged(({ payload }) => {
        if (!stopped) focus.change(payload);
      })
      .then(async (off) => {
        const focused = await appWindow.isFocused().catch(() => true);
        if (!stopped) focus.begin(focused);
        return off;
      })
      .catch(() => {
        if (!stopped) setWindowError(true);
      });
    return () => {
      stopped = true;
      focus.stop();
      void listener.then((off) => off?.());
    };
  }, [watchFocus, awaySeconds]);

  const watchState = watches(config, "WindowState");
  const onState = useEffectEvent((minimized: boolean) =>
    reports.signal(questionId, { kind: "WindowState", minimized }),
  );
  useEffect(() => {
    if (!watchState) return;
    let stopped = false;
    let previous = false;
    const appWindow = getCurrentWindow();
    const check = async () => {
      const minimized = await appWindow.isMinimized();
      if (stopped || minimized === previous) return;
      previous = minimized;
      onState(minimized);
    };
    const fail = () => {
      if (!stopped) setWindowError(true);
    };
    const listener = appWindow.onResized(() => void check().catch(fail)).catch(fail);
    const timer = window.setInterval(() => void check().catch(fail), 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      void listener.then((off) => off?.());
    };
  }, [watchState]);

  const { restrictedInput } = config;
  const onInput = useEffectEvent((input: RestrictedInput, blocked: boolean) =>
    reports.signal(questionId, { kind: "RestrictedInput", input, blocked }),
  );
  useEffect(() => {
    if (!restrictedInput) return;
    return watchInput(document, restrictedInput === "Block", onInput);
  }, [restrictedInput]);

  const interval = takesScreenshot(config, "Interval")
    ? config.screenshots?.intervalSeconds
    : undefined;
  const onInterval = useEffectEvent(() => reports.signal(questionId, { kind: "Interval" }));
  useEffect(() => {
    if (!interval) return;
    return repeat(
      nativeWait,
      () => jitter(interval * 1000),
      () => void onInterval(),
    );
  }, [interval]);

  return (
    <>
      <div className="monitoring">
        <span>Monitoring on</span>
        {windowError && <span role="alert">Could not monitor the exam window.</span>}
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
