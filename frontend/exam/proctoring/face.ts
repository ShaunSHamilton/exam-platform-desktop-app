import { openDetector } from "./vision/detector";
import type { Seen } from "./vision/model";
import { PictureWatch, type PictureProblem } from "./vision/watch";
import type { Wait } from "./wait";

const everyMs = 500;
/** Eyes move faster than people. */
const gazeEveryMs = 250;
const width = 640;

/** At is when the picture was taken, since checking it takes a different time on each computer. */
export type Sample = Seen & { at: number; full: boolean; problem?: PictureProblem };

/** Looks for faces a few times a second until stopped. Pictures never leave this device. */
export async function watchFaces(
  video: HTMLVideoElement,
  signal: AbortSignal,
  wait: Wait,
  gaze: boolean,
  onSample: (sample: Sample) => void,
) {
  const detector = await openDetector(gaze);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas.");
    const picture = new PictureWatch();
    while (!signal.aborted) {
      const shown = !video.paused && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      if (shown && video.videoWidth > 0) {
        const at = performance.now();
        canvas.width = width;
        canvas.height = Math.round((width * video.videoHeight) / video.videoWidth);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const { fresh, problem } = picture.next(frame, at);
        const seen = await detector.see(frame);
        if (signal.aborted) return;
        // A picture that is shown again says nothing about where someone looks now.
        const look = fresh ? seen?.look : undefined;
        if (seen) onSample({ ...seen, look, at, full: detector.full, problem });
      } else onSample({ faces: 0, at: performance.now(), full: detector.full });
      await wait(gaze ? gazeEveryMs : everyMs);
    }
  } finally {
    detector.close();
  }
}
