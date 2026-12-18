import PicoFace from "picoface";

export class FacePresence {
  private seen = false;
  private misses = 0;

  sample(present: boolean) {
    this.misses = present ? 0 : this.misses + 1;
    if (present) this.seen = true;
    return this.misses >= 3 && this.lost();
  }

  lost() {
    const wasPresent = this.seen;
    this.seen = false;
    return wasPresent;
  }
}

export async function watchFace(
  video: HTMLVideoElement,
  signal: AbortSignal,
  onSample: (present: boolean) => void,
) {
  const response = await fetch("/proctoring/classifier.dat", { signal });
  if (!response.ok) throw new Error();
  const cascade = await response.arrayBuffer();
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error();
  canvas.width = 320;
  canvas.height = Math.round((320 * video.videoHeight) / video.videoWidth);
  const detect = PicoFace(cascade, { initialsize: 0.15, rotation: [0, 30, 330], memory: 3 });
  const stop = () => detect.terminate();
  signal.addEventListener("abort", stop, { once: true });
  try {
    while (!signal.aborted) {
      if (video.paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        onSample(false);
      } else {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const faces = await detect(context.getImageData(0, 0, canvas.width, canvas.height));
        if (signal.aborted) return;
        onSample(faces.some(({ q }) => q > 30));
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 500));
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
