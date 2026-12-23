import { invoke } from "@tauri-apps/api/core";

export type Wait = (ms: number) => Promise<void>;

export const nativeWait: Wait = (ms) =>
  invoke<void>("wait", { ms: Math.round(ms) }).catch(
    () => new Promise((resolve) => setTimeout(resolve, ms)),
  );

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
