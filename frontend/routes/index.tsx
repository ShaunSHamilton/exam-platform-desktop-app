import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useAttempt } from "../attempt";

export const Route = createFileRoute("/")({
  component: HomePage,
});

function HomePage() {
  const { view, busy, run } = useAttempt();
  if (view.page === "exam") return <Navigate to="/exam" replace />;
  return view.page === "ready" ? (
    <button disabled={busy} onClick={() => run("start")}>
      Start Exam Attempt
    </button>
  ) : (
    <button disabled={busy} onClick={() => run("open_web_app")}>
      Open Exam Platform in Browser
    </button>
  );
}
