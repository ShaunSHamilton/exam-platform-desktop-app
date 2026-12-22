import { useEffect, useRef, useState } from "react";
import type { Turn } from "../model";
import { clock, useSeconds } from "../time";
import { captureTurn, type Phase } from "./capture";
import { Player, RecordedAnswer, useMedia } from "./player";

function Recorder({ turn, part }: { turn: Turn; part: number }) {
  const { api, id, active, capture, capturing, settle, expired } = useMedia();
  const [phase, setPhase] = useState<Phase | { kind: "idle" | "requesting" | "saving" }>({
    kind: "idle",
  });
  const [error, setError] = useState("");
  const [unsaved, setUnsaved] = useState<Blob>();
  const controller = useRef<AbortController | null>(null);
  const left = useSeconds("until" in phase ? phase.until : undefined);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!expired) return;
    if (phase.kind === "recording") phase.stop();
    if (phase.kind === "requesting" || phase.kind === "preparing") {
      controller.current?.abort();
      capture("idle");
    }
  }, [expired, phase, capture]);

  async function save(blob?: Blob) {
    capture("active");
    setPhase({ kind: "saving" });
    setError("");
    try {
      if (blob) await api.record(id, part, blob);
      else await api.pass(id, part);
      settle(blob ? "recorded" : "passed");
      capture("idle");
    } catch {
      setUnsaved((previous) => previous ?? blob);
      setError("Could not save this turn.");
      setPhase({ kind: "idle" });
      capture(blob || unsaved ? "active" : "idle");
    }
  }

  function cancel() {
    controller.current?.abort();
    setPhase({ kind: "idle" });
    capture("idle");
  }

  async function start() {
    if (active) return;
    const attempt = new AbortController();
    controller.current = attempt;
    setError("");
    setPhase({ kind: "requesting" });
    capture("requesting");
    try {
      const blob = await captureTurn(turn, attempt.signal, (next) => {
        capture("active");
        setPhase(next);
      });
      if (!attempt.signal.aborted) await save(blob);
    } catch (err) {
      if (attempt.signal.aborted) return;
      setError(
        err instanceof Error && !(err instanceof DOMException)
          ? err.message
          : "Check microphone access and try again.",
      );
      cancel();
    }
  }

  return (
    <div className="recorder" data-capturing={capturing}>
      <div className="record-controls" data-phase={phase.kind}>
        {phase.kind === "idle" &&
          (unsaved ? (
            <button onClick={() => save(unsaved)}>Retry save</button>
          ) : (
            <>
              <button className="primary" disabled={!!active} onClick={start}>
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  width="19"
                  height="19"
                  aria-hidden="true"
                >
                  <rect x="7" y="1" width="6" height="11" rx="3" />
                  <path d="M4 8a6 6 0 0 0 12 0M10 14v5M6 19h8" />
                </svg>
                Begin
              </button>
              <span>
                {turn.preparationSeconds ? `${turn.preparationSeconds}s prep · ` : ""}
                {turn.answerSeconds
                  ? `${turn.answerSeconds}s to speak`
                  : `Aim for ${turn.targetSeconds}s`}{" "}
                · One take
              </span>
            </>
          ))}
        {phase.kind === "requesting" && (
          <>
            <button onClick={cancel}>Cancel</button>
            <span role="status">Waiting for microphone…</span>
          </>
        )}
        {(phase.kind === "preparing" || phase.kind === "recording") && (
          <div className="record-timing">
            <strong role="status">
              {phase.kind === "preparing" ? "Recording starts in" : "Recording"}
            </strong>
            <span role="timer">
              {phase.kind === "preparing" ? (
                <b>{left}s</b>
              ) : turn.targetSeconds ? (
                <>
                  <b>{clock(3 * turn.targetSeconds - left)}</b> elapsed
                </>
              ) : (
                <>
                  <b>{clock(left)}</b> left
                </>
              )}
            </span>
          </div>
        )}
        {phase.kind === "preparing" && !!turn.preparationSeconds && (
          <button className="primary" onClick={phase.start}>
            Start recording now
          </button>
        )}
        {phase.kind === "recording" && (
          <button className="stop-recording" onClick={phase.stop}>
            Stop
          </button>
        )}
        {phase.kind === "saving" && <span role="status">Saving…</span>}
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button disabled={!!active} onClick={() => (expired ? capture("idle") : save())}>
            {unsaved ? "Discard answer" : "Skip turn"}
          </button>
        </div>
      )}
    </div>
  );
}

export function Speaking({ turns }: { turns: Turn[] }) {
  const { progress } = useMedia();
  const [part, setPart] = useState(progress.takes.length);
  const turn = turns[part];
  const reading = useSeconds(progress.readUntil);
  if (reading) return <p role="status">Reading time · {clock(reading)}</p>;
  if (turn && progress.takes[part] && part + 1 < turns.length)
    return (
      <div className="stack">
        <strong role="status">
          Turn {part + 1} {progress.takes[part]}
        </strong>
        <button onClick={() => setPart(part + 1)}>Continue</button>
      </div>
    );
  if (!turn || progress.takes[part])
    return (
      <div className="stack">
        <strong role="status">{progress.takes.includes("passed") ? "Finished" : "Recorded"}</strong>
        {progress.takes.map((take, i) =>
          take === "recorded" ? (
            <RecordedAnswer key={i} part={i} />
          ) : (
            <span key={i}>Turn {i + 1} skipped</span>
          ),
        )}
      </div>
    );
  return (
    <div className="stack" key={part}>
      {turns.length > 1 && (
        <strong role="status">
          Turn {part + 1} of {turns.length}
        </strong>
      )}
      {turn.audio && <Player clip={turn.audio} label="prompt" />}
      <Recorder turn={turn} part={part} />
    </div>
  );
}
