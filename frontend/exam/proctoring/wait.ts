import { invoke } from "@tauri-apps/api/core";

export type Wait = (ms: number) => Promise<void>;

export const nativeWait: Wait = (ms) =>
  invoke<void>("wait", { ms: Math.round(ms) }).catch(
    () => new Promise((resolve) => setTimeout(resolve, ms)),
  );

const beatMs = 5_000;
const suspendedMs = 15_000;

/** A computer that sleeps, or an app that is paused, skips beats. */
export function watchSuspend(wait: Wait, onResume: (ms: number) => void, now = Date.now) {
  let last = now();
  return repeat(
    wait,
    () => beatMs,
    () => {
      const missed = now() - last - beatMs;
      last = now();
      if (missed > suspendedMs) onResume(missed);
    },
  );
}

export function repeat(wait: Wait, delay: () => number, run: () => void) {
  let stopped = false;
  void (async () => {
    while (true) {
      await wait(delay());
      if (stopped) return;
      run();
    }
  })();
  return () => {
    stopped = true;
  };
}
