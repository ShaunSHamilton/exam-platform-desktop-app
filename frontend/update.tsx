import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState, type ReactNode } from "react";

type Status =
  | { state: "checking" }
  | { state: "current" }
  | { state: "available"; version: string }
  | { state: "installing"; progress: number | null }
  | { state: "failed"; message: string };

type Command = "check_update" | "install_update";

export function UpdateGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const revision = useRef(0);

  async function refresh() {
    const current = ++revision.current;
    try {
      const next = await invoke<Status>("update_status");
      if (revision.current === current) setStatus(next);
    } catch {
      setError("Could not check for updates. Try again.");
    }
  }

  useEffect(() => {
    const listener = listen("update-changed", () => {
      setError("");
      void refresh();
    });
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void listener
      .then((unlisten) => {
        if (disposed) return unlisten();
        cleanup = unlisten;
        void refresh();
      })
      .catch(() => setError("Could not connect to the desktop app."));
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  async function run(command: Command) {
    setBusy(true);
    setError("");
    try {
      await invoke(command);
    } catch (err) {
      setError(String(err));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  if (status?.state === "current") return children;
  const message = error || (status?.state === "failed" && status.message);
  return (
    <>
      {message && <p role="alert">{message}</p>}
      {status?.state === "checking" && <p>Checking for updates…</p>}
      {status?.state === "available" && (
        <>
          <h1>Update required</h1>
          <p>Version {status.version} must be installed before you continue.</p>
          <button disabled={busy} onClick={() => run("install_update")}>
            Install Update
          </button>
        </>
      )}
      {status?.state === "installing" && (
        <>
          <p>Installing update. The app will restart when it is done.</p>
          <progress max={100} value={status.progress ?? undefined} />
        </>
      )}
      {(status?.state === "failed" || (!status && error)) && (
        <button disabled={busy} onClick={() => run("check_update")}>
          Try Again
        </button>
      )}
    </>
  );
}
