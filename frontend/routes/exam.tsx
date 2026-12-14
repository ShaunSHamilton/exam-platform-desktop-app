import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useAttempt } from "../attempt";
import { MultipleChoice } from "../components/question-kinds/multiple-choice";

export const Route = createFileRoute("/exam")({
  component: ExamPage,
});

function ExamPage() {
  const { view, busy, run } = useAttempt();
  if (view.page !== "exam") return <Navigate to="/" replace />;
  return (
    <>
      <MultipleChoice prompt={view.prompt} />
      <button disabled={busy} onClick={() => run("submit")}>
        Submit Exam
      </button>
    </>
  );
}
