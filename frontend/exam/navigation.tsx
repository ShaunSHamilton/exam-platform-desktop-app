import { useRef, useState } from "react";
import type { Completion, Paper } from "./model";
import type { SaveState } from "./draft";

export type Statuses = Record<string, Completion>;

export function Navigator({
  paper,
  index,
  statuses,
  disabled,
  playing,
  move,
  state,
  retry,
}: {
  paper: Paper;
  index: number;
  statuses: Statuses;
  disabled: boolean;
  playing: boolean;
  move: (index: number | "finish") => void;
  state?: SaveState;
  retry: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [finishing, setFinishing] = useState(false);
  const [leaving, setLeaving] = useState<number>();
  const ids = paper.sections.flatMap((s) => s.ids);
  const answered = ids.filter((id) => statuses[id] === "answered").length;
  const last = index === ids.length - 1;
  function open(confirm: boolean) {
    setLeaving(undefined);
    setFinishing(confirm);
    dialog.current?.showModal();
  }
  function go(target: number | "finish") {
    if (playing && target !== "finish" && target !== index && leaving === undefined) {
      setLeaving(target);
      if (!dialog.current?.open) dialog.current?.showModal();
      return;
    }
    dialog.current?.close();
    setLeaving(undefined);
    if (target !== index) move(target);
  }
  return (
    <>
      <footer className="exam-foot">
        <div className="bar">
          <button
            className="overview-button"
            disabled={disabled}
            aria-haspopup="dialog"
            aria-label="Questions"
            onClick={() => open(false)}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M2 2h5v5H2zM11 2h5v5h-5zM2 11h5v5H2zM11 11h5v5h-5z" />
            </svg>
            <span>Questions</span>
          </button>
          <span className="save" role="status">
            {state === "pending" ? (
              "Saving…"
            ) : state === "failed" ? (
              <button disabled={disabled} onClick={retry}>
                Retry save
              </button>
            ) : state === "saved" ? (
              "Saved"
            ) : (
              ""
            )}
          </span>
          <button disabled={disabled || index === 0} onClick={() => go(index - 1)}>
            Previous
          </button>
          <button
            className="primary"
            disabled={disabled}
            onClick={() => (last ? open(true) : go(index + 1))}
          >
            {last ? "Finish" : "Next"}
          </button>
        </div>
      </footer>
      <dialog
        ref={dialog}
        className="overview"
        aria-labelledby="overview-title"
        closedby="any"
        onClose={() => setLeaving(undefined)}
      >
        <header>
          <h2 id="overview-title">
            {leaving !== undefined
              ? "Stop audio and leave?"
              : finishing
                ? `${paper.finishLabel}?`
                : "Questions"}
          </h2>
          <button aria-label="Close" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>
        <p>
          {leaving !== undefined
            ? "This play will still count."
            : `${answered} of ${ids.length} answered`}
        </p>
        {!finishing && leaving === undefined && (
          <nav aria-label="Go to question">
            {paper.sections.map((s) => (
              <section key={s.title}>
                <h3>{s.title}</h3>
                <div className="question-grid">
                  {s.ids.map((id) => {
                    const n = ids.indexOf(id);
                    const status = statuses[id] ?? "empty";
                    const name = paper.labels?.[id];
                    return (
                      <button
                        key={id}
                        className={status}
                        title={name}
                        aria-label={`Question ${n + 1}${name ? `: ${name}` : ""}, ${status === "empty" ? "unanswered" : status}`}
                        aria-current={n === index ? "step" : undefined}
                        onClick={() => go(n)}
                      >
                        {n + 1}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </nav>
        )}
        <footer>
          <button onClick={() => dialog.current?.close()}>Back</button>
          {leaving !== undefined ? (
            <button className="primary" onClick={() => go(leaving)}>
              Leave question
            </button>
          ) : finishing ? (
            <button className="primary" onClick={() => go("finish")}>
              {paper.finishLabel}
            </button>
          ) : (
            <button className="primary" onClick={() => setFinishing(true)}>
              {paper.finishLabel}…
            </button>
          )}
        </footer>
      </dialog>
    </>
  );
}
