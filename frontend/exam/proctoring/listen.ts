import { invoke } from "@tauri-apps/api/core";
import type { Heard } from "./noise";
import tap from "./tap.js?url&no-inline";

/** The voice detector only understands this rate. */
const sampleRate = 16_000;
const maxWaiting = 20;
/** The time is when the sound was made. Checking it can lag behind on a slow computer. */
type Batch = { samples: Int16Array<ArrayBuffer>; at: number };
/** Sound comes in several times a second. Without any for this long, something broke. */
const stalledMs = 5_000;

/** One check after another, also across restarts, so that old sound never follows a reset. */
let work: Promise<unknown> = Promise.resolve();
const queue = <T>(signal: AbortSignal, command: string, data?: Uint8Array) => {
  const result = work.then(() => {
    signal.throwIfAborted();
    return invoke<T>(command, data);
  });
  work = result.catch(() => undefined);
  return result;
};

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
  onHeard: (heard: Heard, ms: number, at: number) => void,
  onEnd: () => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: unchanged, video: false });
  let alive = true;
  const watchdog = setInterval(() => {
    if (!alive) onEnd();
    alive = false;
  }, stalledMs);
  const release = () => {
    clearInterval(watchdog);
    stream.getTracks().forEach((track) => track.stop());
  };
  if (signal.aborted) return release();
  signal.addEventListener("abort", release, { once: true });
  let context: AudioContext | undefined;
  try {
    context = new AudioContext({ sampleRate });
    const close = () => void context?.close().catch(() => undefined);
    signal.addEventListener("abort", close, { once: true });
    if (context.sampleRate !== sampleRate) throw new Error("Unsupported sample rate.");
    await context.audioWorklet.addModule(tap);
    await queue(signal, "start_listening");
    if (signal.aborted) return;
    const node = new AudioWorkletNode(context, "tap");
    let waiting = 0;
    node.onprocessorerror = onEnd;
    node.port.onmessage = ({ data }: MessageEvent<Batch>) => {
      // A computer that cannot keep up skips sound instead of falling behind.
      if (signal.aborted || waiting >= maxWaiting) return;
      waiting++;
      void queue<Heard>(signal, "hear", new Uint8Array(data.samples.buffer))
        .then((heard) => {
          if (signal.aborted) return;
          alive = true;
          onHeard(heard, (data.samples.length / sampleRate) * 1_000, data.at);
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
