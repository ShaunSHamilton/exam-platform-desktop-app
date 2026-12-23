import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useEffectEvent, useState } from "react";
import { useConnection } from "../connection";
import type { Monitor, Proctoring, ProctorSignal, RestrictedInput } from "../model";
import { Camera, CameraTest, cameraSettings } from "./camera";
import { Displays } from "./displays";
import { FocusWatch } from "./focus";
import { watchInput } from "./input";
import { Microphone, MicrophoneTest } from "./microphone";
import { SoftwareNotice, SoftwareWatch } from "./software";
import { nativeWait, repeat, watchSuspend } from "./wait";
import { Reports, sendsEvent, takesScreenshot, watches } from "./reports";

const labels: Record<ProctorSignal["kind"], string> = {
  WindowFocus: "window focus changes",
  QuestionNavigation: "question navigation",
  QuestionSubmission: "question submissions",
  FaceLost: "loss of face detection",
  FaceReturned: "your face coming back into view",
  MultipleFaces: "more than one face in view",
  VirtualCamera: "the name of a virtual camera",
  GazeAway: "looking away from the screen for long or often, and to which side",
  GazeReturned: "looking back at the screen",
  Noise: "voices or loud sounds near you (only when, not the sound)",
  NoiseEnded: "how long such sounds last",
  WindowState: "minimizing or restoring the exam window",
  RestrictedInput: "copy, cut, paste, text drop, print, Print Screen or right-click use",
  Interval: "a timer",
  ConnectionLost: "lost connections",
  Suspended: "the computer sleeping or pausing the app",
  MonitoringStatus: "monitoring features that stop or start working",
  Displays: "several or mirrored displays, and changes to them",
  Software: "names of software the app looks for, when it starts or stops",
};
const triggers = Object.keys(labels) as ProctorSignal["kind"][];

function moments(config: Proctoring) {
  const seconds = config.screenshots?.intervalSeconds;
  return triggers
    .filter((trigger) => takesScreenshot(config, trigger))
    .map((trigger) =>
      trigger === "Interval" ? `a timer, about every ${seconds} seconds` : labels[trigger],
    );
}

/** Ends a sentence with a few items, or shows many as a list that is easier to read. */
function Items({ items }: { items: string[] }) {
  if (items.length <= 3) return <> {items.join("; ")}.</>;
  return (
    <>
      :
      <ul className="proctor-items">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  );
}

export function jitter(ms: number, random = Math.random()) {
  return ms * (0.75 + random / 2);
}

export function monitored(config: Proctoring) {
  return Boolean(
    config.events?.length ||
    cameraSettings(config) ||
    config.microphone ||
    config.monitors ||
    config.restrictedInput ||
    config.contentProtection === true ||
    config.software ||
    triggers.some((trigger) => takesScreenshot(config, trigger)),
  );
}

export function ProctorNotice({ config }: { config: Proctoring }) {
  if (!monitored(config)) return null;
  const screenshots = triggers.some((trigger) => takesScreenshot(config, trigger));
  const events = triggers.filter((trigger) => sendsEvent(config, trigger));
  const camera = cameraSettings(config);
  return (
    <section className="proctor-notice">
      <h1>Exam monitoring</h1>
      <p>The timer and monitoring begin when you start the exam.</p>
      <ul>
        {events.length > 0 && (
          <li>
            The exam service receives
            <Items items={events.map((kind) => labels[kind])} />
          </li>
        )}
        {screenshots && (
          <li>
            The exam service receives screenshots of{" "}
            {config.screenshots?.allDisplays ? "all your displays" : "your entire primary display"}{" "}
            on
            <Items items={moments(config)} />{" "}
            {takesScreenshot(config, "WindowFocus") && (
              <>
                If you switch to another window, the screenshot shows{" "}
                {config.screenshots?.allDisplays
                  ? "that window too"
                  : "the entire display that window is on"}
                {config.screenshots?.awaySeconds
                  ? ` and repeats every ${config.screenshots.awaySeconds} seconds until you return`
                  : ""}
                .{" "}
              </>
            )}
            Close private windows and notifications. Screenshots can include other apps and the
            camera preview. <ScreenshotCheck required={config.screenshots?.required === true} />
          </li>
        )}
        {config.webcam === true && <li>You’ll see a live camera preview.</li>}
        {camera?.faces && (
          <li>
            Your camera checks for a face on this device, not your identity. No video is uploaded.
            {config.multipleFaces === true && " The app also notices when more people are in view."}
          </li>
        )}
        {camera?.gaze && (
          <li>
            The app estimates on this device whether you look at the screen. It reports when you
            look away for {camera.gaze.awaySeconds} seconds, or many times to the same side. Looking
            at the keyboard while you type is fine. The estimate can be wrong.
          </li>
        )}
        {camera?.virtual && (
          <li>
            {camera.virtual === "Block"
              ? "Use a real camera. Virtual cameras do not work in this exam."
              : "The app checks whether your camera is a virtual one."}
          </li>
        )}
        {config.microphone && (
          <li>
            The app listens for{" "}
            {config.microphone === "Voice" ? "voices" : "voices and loud sounds"} on this device. It
            does not record or send what it hears, and it stops listening while an exam recording
            plays or you record an answer. Take the exam in a quiet place.
          </li>
        )}
        {config.microphone && (
          <li>
            <MicrophoneTest mode={config.microphone} />
          </li>
        )}
        {camera && (
          <li>
            <CameraTest settings={camera} />
          </li>
        )}
        {config.monitors && <li>The app checks how many displays are connected.</li>}
        {config.monitors === "Block" && (
          <li>
            Displays other than the one with the exam are covered until the exam ends. Disconnect
            them if you can.
          </li>
        )}
        {config.focusedApp === true && watches(config, "WindowFocus") && (
          <li>If you switch to another app, the exam service receives its name.</li>
        )}
        {config.software && <SoftwareNotice settings={config.software} />}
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

function ScreenshotCheck({ required }: { required: boolean }) {
  const [works, setWorks] = useState<boolean>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stopped = false;
    setWorks(undefined);
    void invoke<boolean>("check_screenshots")
      .catch(() => false)
      .then((next) => {
        if (!stopped) setWorks(next);
      });
    return () => {
      stopped = true;
    };
  }, [retry]);
  if (works === undefined)
    return <span role="status">Testing a screenshot now. It is not kept or sent.</span>;
  if (works) return <span role="status">Screenshots work on this computer.</span>;
  return (
    <span role="alert">
      Screenshots do not work on this computer. Allow this app to record the screen in your system
      settings, then restart the app.{" "}
      {required ? "You cannot start this exam without them." : "You can still start the exam."}{" "}
      <button onClick={() => setRetry(retry + 1)}>Test again</button>
    </span>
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
  const camera = cameraSettings(config);
  const [windowError, setWindowError] = useState(false);
  const onStatus = useEffectEvent((component: Monitor, working: boolean) =>
    reports.status(questionId, component, working),
  );
  const status = (component: Monitor, working: boolean) =>
    reports.status(questionId, component, working);
  useEffect(() => {
    if (windowError) onStatus("ExamWindow", false);
  }, [windowError]);

  useConnection((offlineMs) => {
    if (watches(config, "ConnectionLost")) {
      void reports.signal(questionId, { kind: "ConnectionLost", offlineMs });
    }
  });

  const watchSleep = watches(config, "Suspended");
  const onResume = useEffectEvent((durationMs: number) =>
    reports.signal(questionId, { kind: "Suspended", durationMs }),
  );
  useEffect(() => {
    if (!watchSleep) return;
    return watchSuspend(nativeWait, (ms) => void onResume(ms));
  }, [watchSleep]);

  const { contentProtection } = config;
  useEffect(() => {
    if (!contentProtection) return;
    let stopped = false;
    let changed = false;
    const listener = listen<boolean>("protection-changed", ({ payload }) => {
      changed = true;
      if (!stopped) onStatus("ContentProtection", payload);
    });
    // Protection starts before this page does, so its first failure may have passed already.
    void listener
      .then(() => invoke<boolean>("protection_works"))
      .then((works) => {
        if (!stopped && !changed) onStatus("ContentProtection", works);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      void listener.then((off) => off()).catch(() => undefined);
    };
  }, [contentProtection]);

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
        {config.monitors && (
          <Displays
            allowDisable={config.monitors === "AllowDisable"}
            onChange={(count, mirrored) =>
              reports.signal(questionId, { kind: "Displays", count, mirrored })
            }
            onStatus={(working) => status("Displays", working)}
          />
        )}
        {config.microphone && (
          <Microphone
            mode={config.microphone}
            onSignal={(signal) => reports.signal(questionId, signal)}
            onStatus={status}
          />
        )}
        {config.software && (
          <SoftwareWatch
            onChange={(change) => reports.signal(questionId, { kind: "Software", ...change })}
            onStatus={(working) => status("Software", working)}
          />
        )}
      </div>
      {camera && (
        <Camera
          settings={camera}
          onSignal={(signal) => reports.signal(questionId, signal)}
          onStatus={status}
        />
      )}
    </>
  );
}
