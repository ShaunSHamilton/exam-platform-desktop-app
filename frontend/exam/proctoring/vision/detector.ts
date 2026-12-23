import PicoFace from "picoface";
import type { Request, Response } from "./worker";

const loadMs = 30_000;
const answerMs = 10_000;

export type Detector = {
  /** False when only the presence of a face can be told, not how many there are. */
  full: boolean;
  faces(frame: ImageData): Promise<number>;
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

/** Old systems cannot run the model. They get a simple check for one face instead. */
export const openDetector = () =>
  openModel().catch((error: unknown) => {
    console.warn("Using the basic face check.", error);
    return openBasic();
  });
