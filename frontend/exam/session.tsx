import { useEffect, useRef, useState } from "react";
import type { ExamApi } from "./api";
import { Draft, type SaveState } from "./draft";
import { MediaContext, type CaptureState, type Playback } from "./media/player";
import { completion, type Answer, type Delivery, type Paper, type Progress } from "./model";
import { Navigator, type Statuses } from "./navigation";
import { monitored, ProctoringControls, ProctorNotice } from "./proctoring/proctoring";
import { Reports } from "./proctoring/reports";
import { QuestionMarkdown } from "./questions/markdown";
import { QuestionBody } from "./questions/question";
import { Countdown } from "./time";
import "./style.css";

type SittingProps = {
  api: ExamApi;
  paper: Paper;
  deadline: number;
  onFinish: () => Promise<void>;
};

export function ExamSession({ api, paper, deadline, onFinish }: SittingProps) {
  const [accepted, setAccepted] = useState(false);
  const [reportError, setReportError] = useState(false);
  const [reports] = useState(
    () => new Reports(api, paper.proctoring ?? {}, () => setReportError(true)),
  );
  const [statuses, setStatuses] = useState<Statuses>(paper.statuses ?? {});
  const [expired, setExpired] = useState(false);
  const [index, setIndex] = useState(0);
  const ids = paper.sections.flatMap((s) => s.ids);
  const id = ids[index]!;
  if (!accepted && !expired && monitored(reports.config)) {
    return (
      <ProctorNotice
        config={reports.config}
        deadline={deadline}
        onExpire={setExpired}
        accept={() => setAccepted(true)}
      />
    );
  }
  return (
    <div className="exam">
      <header className="exam-head">
        <div className="bar">
          <img src="/logo.svg" alt="" width="30" height="30" />
          <strong>{paper.title}</strong>
          <Countdown deadline={deadline} onExpire={setExpired} />
          {accepted && !expired && <ProctoringControls reports={reports} questionId={id} />}
        </div>
        {reportError && (
          <p className="report-error" role="alert">
            Some monitoring data could not be sent. You can continue the exam.
          </p>
        )}
      </header>
      <Page
        key={id}
        api={api}
        paper={paper}
        index={index}
        id={id}
        statuses={statuses}
        expired={expired}
        leave={async (target, next, changed) => {
          if (accepted && !expired) {
            await Promise.all([
              changed && reports.signal(id, { kind: "QuestionSubmission" }),
              target !== "finish" &&
                reports.signal(id, { kind: "QuestionNavigation", toQuestionId: ids[target]! }),
            ]);
          }
          if (target === "finish") {
            await reports.submit();
            await onFinish();
          } else {
            setStatuses(next);
            setIndex(target);
          }
        }}
      />
    </div>
  );
}

function Page({
  api,
  paper,
  id,
  index,
  statuses,
  expired,
  leave,
}: {
  api: ExamApi;
  paper: Paper;
  id: string;
  index: number;
  statuses: Statuses;
  expired: boolean;
  leave: (target: number | "finish", statuses: Statuses, changed: boolean) => Promise<void>;
}) {
  const [delivery, setDelivery] = useState<Delivery>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [submitError, setSubmitError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [captureState, capture] = useState<CaptureState>("idle");
  const capturing = captureState !== "idle";
  const [active, activate] = useState<Playback | null>(null);
  const initial = useRef<Answer | undefined>(undefined);
  const [state, report] = useState<SaveState>();
  const changed = useRef(false);
  const [draft] = useState(
    () =>
      new Draft(async (answer) => {
        await api.save(id, answer);
        changed.current = true;
      }, report),
  );
  const heading = useRef<HTMLDivElement>(null);
  const section = paper.sections.find((s) => s.ids.includes(id))!;
  const total = paper.sections.reduce((n, s) => n + s.ids.length, 0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api
        .question(id, controller.signal)
        .then((next) => {
          if (controller.signal.aborted) return;
          initial.current = next.progress.answer;
          setDelivery(next);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Could not load this question.");
        });
    });
    return () => {
      controller.abort();
      void draft.flush();
    };
  }, [api, id, draft, retry]);
  const item = delivery?.item;
  useEffect(() => {
    if (item) heading.current?.focus({ preventScroll: true });
  }, [item]);

  const current = delivery
    ? { ...statuses, [id]: completion(delivery.item.task, delivery.progress) }
    : statuses;
  const disabled = busy || capturing || active?.kind === "loading";
  async function move(target: number | "finish") {
    if (disabled) return;
    setBusy(true);
    setSubmitError(false);
    try {
      if (!(await draft.flush())) return;
      const submitted = changed.current;
      changed.current = false;
      await leave(target, current, submitted);
    } catch {
      setSubmitError(true);
    } finally {
      setBusy(false);
    }
  }

  function updateProgress(update: (progress: Progress) => Progress) {
    setDelivery((previous) => previous && { ...previous, progress: update(previous.progress) });
  }

  function answer(next: Answer) {
    updateProgress((progress) => ({ ...progress, answer: next }));
    draft.change(next);
  }

  const failure =
    state === "failed"
      ? "Answer not saved. Try again."
      : submitError
        ? "Could not finish. Try again."
        : undefined;
  if (expired && !capturing)
    return (
      <section className="question stack" role="status">
        <h1>Time’s up</h1>
        {failure && <p role="alert">{failure}</p>}
        {state === "failed" && (
          <button
            disabled={busy}
            onClick={() => {
              const answer = draft.discard(initial.current);
              updateProgress((progress) => ({ ...progress, answer }));
              report(undefined);
            }}
          >
            Discard unsaved changes
          </button>
        )}
        <button className="primary" disabled={busy} onClick={() => move("finish")}>
          {paper.finishLabel}
        </button>
      </section>
    );

  return (
    <>
      <div className="exam-scroll" inert={busy}>
        <article className="question">
          <p className="position">
            {section.title} <span>/</span> Question {index + 1} of {total}
          </p>
          {failure && <p role="alert">{failure}</p>}
          {error && (
            <p role="alert">
              {error}{" "}
              {!delivery && <button onClick={() => setRetry((n) => n + 1)}>Try again</button>}
            </p>
          )}
          {!delivery && !error && <p role="status">Loading…</p>}
          {delivery && (
            <>
              <div className="question-prompt" tabIndex={-1} ref={heading}>
                <QuestionMarkdown prompt>{delivery.item.prompt}</QuestionMarkdown>
              </div>
              <MediaContext.Provider
                value={{
                  api,
                  id,
                  active,
                  activate,
                  captureState,
                  capture,
                  expired,
                  progress: delivery.progress,
                  spend(src, count) {
                    updateProgress((progress) => ({
                      ...progress,
                      plays: { ...progress.plays, [src]: count },
                    }));
                  },
                  settle(take) {
                    changed.current = true;
                    updateProgress((progress) => ({
                      ...progress,
                      takes: [...progress.takes, take],
                    }));
                    report("saved");
                  },
                }}
              >
                <QuestionBody item={delivery.item} onAnswer={answer} />
              </MediaContext.Provider>
            </>
          )}
        </article>
      </div>
      <Navigator
        paper={paper}
        index={index}
        statuses={current}
        disabled={disabled}
        playing={active?.kind === "prompt"}
        move={move}
        state={state}
        retry={() => void draft.flush()}
      />
    </>
  );
}
