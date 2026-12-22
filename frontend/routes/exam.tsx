import { createFileRoute, Navigate } from "@tanstack/react-router";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { useAttempt } from "../attempt";
import { liveApi } from "../exam/live";
import { LoadPaper } from "../exam/paper";
import { ExamSession } from "../exam/session";

export const Route = createFileRoute("/exam")({
  component: ExamPage,
});

function ExamPage() {
  const { view } = useAttempt();
  if (view.page !== "exam") return <Navigate to="/" replace />;
  return <LiveExam remainingMs={view.remainingMs} />;
}

function LiveExam({ remainingMs }: { remainingMs: number }) {
  const { refresh } = useAttempt();
  const [deadline] = useState(() => performance.now() + remainingMs);
  return (
    <>
      <ExitConfirmation />
      <LoadPaper api={liveApi}>
        {(paper) => (
          <ExamSession api={liveApi} paper={paper} deadline={deadline} onFinish={refresh} />
        )}
      </LoadPaper>
    </>
  );
}

function ExitConfirmation() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const listener = getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault();
      dialog.current?.showModal();
    });
    return () => {
      void listener.then((unlisten) => unlisten());
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="overview"
      aria-labelledby="exit-title"
      aria-describedby="exit-warning"
    >
      <h2 id="exit-title">Are you sure you want to exit?</h2>
      <p id="exit-warning">
        Your attempt will be marked incomplete. You won’t be able to resume it.
      </p>
      <footer>
        <button onClick={() => dialog.current?.close()}>Cancel</button>
        <button className="primary" onClick={() => getCurrentWindow().destroy()}>
          Exit exam
        </button>
      </footer>
    </dialog>
  );
}
