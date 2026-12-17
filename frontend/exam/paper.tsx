import { useEffect, useState, type ReactNode } from "react";
import type { ExamApi } from "./api";
import type { Paper } from "./model";

export function LoadPaper({
  api,
  children,
  onExit,
}: {
  api: ExamApi;
  children: (paper: Paper) => ReactNode;
  onExit?: () => void;
}) {
  const [paper, setPaper] = useState<Paper>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api
        .paper(controller.signal)
        .then((next) => {
          if (!controller.signal.aborted) setPaper(next);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    });
    return () => controller.abort();
  }, [api, retry]);

  if (paper) return children(paper);
  if (!error) return <p role="status">Loading…</p>;
  return (
    <>
      <p role="alert">Could not load the exam.</p>
      <button onClick={() => setRetry((n) => n + 1)}>Try again</button>
      {onExit && <button onClick={onExit}>Back</button>}
    </>
  );
}
