import { useEffect, useEffectEvent, useState } from "react";
import { onSoundUse, soundInUse } from "../media/sound";
import type { Monitor, Proctoring, ProctorSignal } from "../model";
import { listen } from "./listen";
import { NoiseWatch } from "./noise";

type Mode = NonNullable<Proctoring["microphone"]>;

/** Lets echoes of what the app played die out. */
const resumeMs = 1_000;
/** The system may ask the candidate first, and they may not answer. */
const askingMs = 15_000;
const neverHeardMs = 60_000;
const mutedMs = 5 * 60_000;

export function Microphone({
  mode,
  onSignal,
  onStatus,
}: {
  mode: Mode;
  onSignal?: (signal: ProctorSignal) => void;
  onStatus?: (component: Monitor, working: boolean) => void;
}) {
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [status, setStatus] = useState("");
  const signals = useEffectEvent((found: ProctorSignal[]) =>
    found.forEach((signal) => onSignal?.(signal)),
  );
  const report = useEffectEvent((working: boolean) => onStatus?.("Microphone", working));

  useEffect(() => {
    const watch = new NoiseWatch(mode === "Sound");
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let everHeard = false;
    let silentMs = 0;
    function stop() {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      signals(watch.stop());
    }
    function fail() {
      stop();
      off();
      setError(true);
      report(false);
    }
    function start() {
      const current = (controller = new AbortController());
      setStatus("Starting microphone…");
      timer = setTimeout(() => {
        setStatus("Allow this app to use your microphone.");
        report(false);
      }, askingMs);
      void listen(
        current.signal,
        (heard, ms, at) => {
          clearTimeout(timer);
          silentMs = heard.silent ? silentMs + ms : 0;
          everHeard ||= !heard.silent;
          const working = silentMs < (everHeard ? mutedMs : neverHeardMs);
          report(working);
          const found = watch.next(heard, ms, at);
          signals(found);
          const talking = watch.talking ? "Voice heard" : "Listening for voices";
          setStatus(working ? talking : "The microphone gives no sound. Is it muted?");
        },
        fail,
      ).catch(() => {
        if (!current.signal.aborted) fail();
      });
    }
    /** The app itself plays or records sound at times. */
    function change() {
      if (soundInUse()) {
        stop();
        setStatus("Not listening");
      } else if (!controller) {
        clearTimeout(timer);
        timer = setTimeout(start, resumeMs);
      }
    }
    const off = onSoundUse(change);
    queueMicrotask(() => {
      if (soundInUse()) change();
      else if (!stopped) start();
    });
    let stopped = false;
    setError(false);
    return () => {
      stopped = true;
      off();
      stop();
    };
  }, [mode, retry]);

  return error ? (
    <span role="alert">
      Check microphone access. <button onClick={() => setRetry(retry + 1)}>Retry</button>
    </span>
  ) : (
    <span role="status">{status}</span>
  );
}

/** Lets candidates fix their microphone before the timer starts. */
export function MicrophoneTest({ mode }: { mode: Mode }) {
  const [shown, setShown] = useState(false);
  return (
    <details onToggle={({ currentTarget }) => setShown(currentTarget.open)}>
      <summary>Test your microphone</summary>
      {shown && <Microphone mode={mode} />}
    </details>
  );
}
