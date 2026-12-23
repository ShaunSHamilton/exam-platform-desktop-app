import { invoke, type InvokeArgs } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Proctoring } from "./exam/model";

type View =
  | { page: "home" }
  | { page: "error"; message: string }
  | { page: "ready"; proctoring: Proctoring }
  | { page: "exam"; remainingMs: number };

type Action = "open_web_app" | "connect" | "start";

const AttemptContext = createContext<{
  view: View;
  busy: boolean;
  run: (action: Action, args?: InvokeArgs) => Promise<void>;
  refresh: () => Promise<void>;
} | null>(null);

export function useAttempt() {
  const attempt = useContext(AttemptContext);
  if (!attempt) throw new Error("Missing attempt provider");
  return attempt;
}

export function AttemptProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const revision = useRef(0);

  async function refresh() {
    const current = ++revision.current;
    try {
      const next = await invoke<View>("view");
      if (revision.current === current) setView(next);
    } catch {
      setError("Could not load the exam. Try again.");
    }
  }

  useEffect(() => {
    const listener = listen("attempt-changed", () => {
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

  const showsExam = view?.page === "exam";
  useEffect(() => {
    if (!view || showsExam) return;
    // The last question can stay on screen until the next frame has been painted.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void invoke("exam_hidden").catch(() => undefined);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [view, showsExam]);

  async function run(action: Action, args?: InvokeArgs) {
    setBusy(true);
    setError("");
    try {
      await invoke(action, args);
    } catch (err) {
      setError(String(err));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  const message = error || (view?.page === "error" && view.message);
  return (
    <>
      {message && <p role="alert">{message}</p>}
      {view && (
        <AttemptContext.Provider value={{ view, busy, run, refresh }}>
          {children}
        </AttemptContext.Provider>
      )}
    </>
  );
}
