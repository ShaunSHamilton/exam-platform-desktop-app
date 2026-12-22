import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useAttempt } from "../attempt";
import { ProctorNotice } from "../exam/proctoring/proctoring";

export const Route = createFileRoute("/")({
  component: HomePage,
});

function HomePage() {
  const { view, busy, run } = useAttempt();
  if (view.page === "exam") return <Navigate to="/exam" replace />;
  if (view.page === "ready") {
    return (
      <>
        <ProctorNotice config={view.proctoring} />
        <button disabled={busy} onClick={() => run("start", { proctoring: view.proctoring })}>
          Start Exam Attempt
        </button>
      </>
    );
  }
  return (
    <>
      <button disabled={busy} onClick={() => run("open_web_app")}>
        Open Exam Platform in Browser
      </button>
      <form
        className="launch-code"
        onSubmit={(event) => {
          event.preventDefault();
          void run("connect", { code: String(new FormData(event.currentTarget).get("code")) });
        }}
      >
        <label htmlFor="launch-code">Launch code</label>
        <div>
          <input
            id="launch-code"
            name="code"
            required
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-describedby="launch-code-help"
          />
          <button disabled={busy}>Connect</button>
        </div>
        <p id="launch-code-help">
          If the web app does not open this app, copy the launch code from the web app and paste it
          here.
        </p>
      </form>
    </>
  );
}
