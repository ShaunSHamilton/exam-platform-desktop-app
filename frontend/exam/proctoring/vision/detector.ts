import PicoFace from "picoface";
import type { Request, Response } from "./worker";

const loadMs = 30_000;
const answerMs = 10_000;

export type Detector = {
  /** False when only the presence of a face can be told, not how many there are. */
  full: boolean;
  /** Nothing when this picture could not be checked. */
  faces(frame: ImageData): Promise<number | undefined>;
  close(): void;
};

async function openModel(): Promise<Detector> {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const answer = (timeoutMs: number) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The face model is too slow.")), timeoutMs);
      worker.onmessage = ({ data }: MessageEvent<Response>) => {
        clearTimeout(timer);
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = () => {
        clearTimeout(timer);
        reject(new Error("The face model did not load."));
      };
    });
  try {
    await answer(loadMs);
  } catch (error) {
    worker.terminate();
    throw error;
  }
  return {
    full: true,
    async faces(frame) {
      const result = answer(answerMs);
      const request: Request = { frame, at: performance.now() };
      worker.postMessage(request, [frame.data.buffer]);
      const data = await result;
      return "faces" in data ? data.faces : 0;
    },
    close: () => worker.terminate(),
  };
}

async function openBasic(): Promise<Detector> {
  const response = await fetch("/proctoring/classifier.dat");
  if (!response.ok) throw new Error("The face check did not load.");
  const cascade = await response.arrayBuffer();
  const detect = PicoFace(cascade, { initialsize: 0.15, rotation: [0, 30, 330], memory: 3 });
  return {
    full: false,
    faces: async (frame) => ((await detect(frame)).some(({ q }) => q > 30) ? 1 : 0),
    close: () => detect.terminate(),
  };
}

const open = { model: openModel, basic: openBasic };

/**
 * Old systems cannot run the model, and it can fail later too. A simple check for one face takes
 * over then.
 */
export async function openDetector({ model, basic } = open): Promise<Detector> {
  const fallBack = (error: unknown) => {
    console.warn("Using the basic face check.", error);
    return basic();
  };
  let current = await model().catch(fallBack);
  let closed = false;
  return {
    get full() {
      return current.full;
    },
    async faces(frame) {
      // The model takes the picture with it, so the basic check starts with the next one.
      if (!current.full) return current.faces(frame);
      return current.faces(frame).catch(async (error: unknown) => {
        if (closed) return 0;
        current.close();
        current = await fallBack(error);
        if (closed) current.close();
        return undefined;
      });
    },
    close() {
      closed = true;
      current.close();
    },
  };
}
