import { openDetector } from "./vision/detector";
import { PictureWatch, type PictureProblem } from "./vision/watch";
import type { Wait } from "./wait";

const everyMs = 500;
const width = 640;

export type Sample = { faces: number; full: boolean; problem?: PictureProblem };

/** Counts faces about twice a second until stopped. Pictures never leave this device. */
export async function watchFaces(
  video: HTMLVideoElement,
  signal: AbortSignal,
  wait: Wait,
  onSample: (sample: Sample) => void,
) {
  const detector = await openDetector();
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas.");
    const picture = new PictureWatch();
    while (!signal.aborted) {
      const shown = !video.paused && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      if (shown && video.videoWidth > 0) {
        canvas.width = width;
        canvas.height = Math.round((width * video.videoHeight) / video.videoWidth);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const problem = picture.next(frame, performance.now());
        const faces = await detector.faces(frame);
        if (signal.aborted) return;
        if (faces !== undefined) onSample({ faces, full: detector.full, problem });
      } else onSample({ faces: 0, full: detector.full });
      await wait(everyMs);
    }
  } finally {
    detector.close();
  }
}
