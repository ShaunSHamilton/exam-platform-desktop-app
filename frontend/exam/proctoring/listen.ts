import { invoke } from "@tauri-apps/api/core";
import type { Heard } from "./noise";
import tap from "./tap.js?url&no-inline";

/** The voice detector only understands this rate. */
const sampleRate = 16_000;
const maxWaiting = 20;

const unchanged = {
  channelCount: 1,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

/**
 * Listens until stopped. Sound goes to the app's own process in memory, is checked there, and is
 * gone after that. It is never written or sent.
 */
export async function listen(
  signal: AbortSignal,
  onHeard: (heard: Heard, ms: number) => void,
  onEnd: () => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: unchanged, video: false });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  if (signal.aborted) return release();
  signal.addEventListener("abort", release, { once: true });
  let context: AudioContext | undefined;
  try {
    context = new AudioContext({ sampleRate });
    const close = () => void context?.close().catch(() => undefined);
    signal.addEventListener("abort", close, { once: true });
    if (context.sampleRate !== sampleRate) throw new Error("Unsupported sample rate.");
    await context.audioWorklet.addModule(tap);
    await invoke("start_listening");
    if (signal.aborted) return;
    const node = new AudioWorkletNode(context, "tap");
    let waiting = 0;
    let last: Promise<unknown> = Promise.resolve();
    node.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
      // A computer that cannot keep up skips sound instead of falling behind.
      if (signal.aborted || waiting >= maxWaiting) return;
      waiting++;
      last = last
        .then(() => invoke<Heard>("hear", new Uint8Array(data.buffer)))
        .then((heard) => {
          if (!signal.aborted) onHeard(heard, (data.length / sampleRate) * 1_000);
        })
        .catch(() => {
          if (!signal.aborted) onEnd();
        })
        .finally(() => waiting--);
    };
    context.createMediaStreamSource(stream).connect(node);
    // The node stays silent. It only runs when it is connected to an output.
    node.connect(context.destination);
    stream.getAudioTracks()[0]!.addEventListener("ended", onEnd, { signal });
    await context.resume();
  } catch (error) {
    release();
    void context?.close().catch(() => undefined);
    throw error;
  }
}
