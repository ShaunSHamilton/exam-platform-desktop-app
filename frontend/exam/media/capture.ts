import type { Turn } from "../model";

export type Phase =
  | { kind: "preparing"; until: number }
  | { kind: "recording"; until: number; stop: () => void };

export async function captureTurn(
  turn: Turn,
  signal: AbortSignal,
  change: (phase: Phase) => void,
): Promise<Blob> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error("Recording is unavailable on this device.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let recorder: MediaRecorder | undefined;
  let abort: () => void = () => {};
  try {
    signal.throwIfAborted();
    // mp4 with opus has been tested on Ubuntu and allows recording.
    // Leaving unset and getting the default did not work.
    const mimeType = ["audio/mp4;codecs=opus"].find((type) =>
      MediaRecorder.isTypeSupported(type),
    );
    const mic = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorder = mic;
    const chunks: Blob[] = [];
    return await new Promise<Blob>((resolve, reject) => {
      const fail = () => reject(new Error("Recording interrupted. Check your microphone."));
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      for (const track of stream.getAudioTracks()) track.onended = fail;
      mic.onerror = fail;
      mic.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      mic.onstop = () => {
        if (!chunks.length) return fail();
        resolve(new Blob(chunks, { type: mic.mimeType || chunks[0]!.type }));
      };
      const start = () => {
        try {
          mic.start();
          const seconds = turn.answerSeconds ?? turn.targetSeconds * 3;
          const stop = () => {
            if (mic.state === "recording") mic.stop();
          };
          timer = setTimeout(stop, seconds * 1000);
          change({ kind: "recording", until: performance.now() + seconds * 1000, stop });
        } catch {
          fail();
        }
      };
      if (turn.preparationSeconds) {
        const delay = turn.preparationSeconds * 1000;
        change({ kind: "preparing", until: performance.now() + delay });
        timer = setTimeout(start, delay);
      } else start();
    });
  } finally {
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    if (recorder?.state === "recording") recorder.stop();
  }
}
