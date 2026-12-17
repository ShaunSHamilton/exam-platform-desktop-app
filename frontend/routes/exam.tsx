import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useState } from "react";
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
    <LoadPaper api={liveApi}>
      {(paper) => (
        <ExamSession live api={liveApi} paper={paper} deadline={deadline} onFinish={refresh} />
      )}
    </LoadPaper>
  );
}
