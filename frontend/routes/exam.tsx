import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useAttempt } from "../attempt";

export const Route = createFileRoute("/exam")({
  component: ExamPage,
});

function ExamPage() {
  const { view, busy, run } = useAttempt();
  if (view.page !== "exam") return <Navigate to="/" replace />;
  return (
    <>
      <h1>{view.prompt}</h1>
      <button disabled={busy} onClick={() => run("submit")}>
        Submit Exam
      </button>
    </>
  );
}
