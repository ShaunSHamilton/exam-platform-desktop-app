import PicoFace from "picoface";
import type { FrameWindow } from "./frame";
import type { Request, Response, Seen } from "./model";

const loadMs = 30_000;
const answerMs = 10_000;

export type Detector = {
  /** False when only the presence of a face can be told, not how many or where they look. */
  full: boolean;
  /** Nothing when this picture could not be checked. */
  see(frame: ImageData): Promise<Seen | undefined>;
  close(): void;
};

/** Something that runs the model and takes messages. */
type Host = {
  port: Pick<Worker | MessagePort, "postMessage" | "onmessage">;
  failed: Promise<never>;
  close(): void;
};

function openWorker(): Host {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const failed = new Promise<never>((_, reject) => {
    worker.onerror = () => reject(new Error("The face model did not load."));
  });
  return { port: worker, failed, close: () => worker.terminate() };
}

/** A hidden page of this app, for systems that only draw 3D in a page. */
async function openFrame(): Promise<Host> {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = "/frontend/exam/proctoring/vision/frame.html";
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  const { port1: port, port2 } = new MessageChannel();
  const close = () => {
    port.close();
    frame.remove();
  };
  const { connect } = frame.contentWindow as FrameWindow;
  if (!connect) {
    close();
    throw new Error("The face model did not load.");
  }
  connect(port2);
  return { port, failed: new Promise(() => {}), close };
}

/** The model needs WebGL. WebKitGTK does not have it in workers. */
function workersDraw() {
  if (typeof OffscreenCanvas === "undefined") return false;
  return new OffscreenCanvas(1, 1).getContext("webgl2") !== null;
}

async function openModel(gaze: boolean): Promise<Detector> {
  const { port, failed, close } = workersDraw() ? openWorker() : await openFrame();
  const answer = (timeoutMs: number) => {
    let timer: ReturnType<typeof setTimeout>;
    const answered = new Promise<Response>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The face model is too slow.")), timeoutMs);
      port.onmessage = ({ data }: MessageEvent<Response>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      };
    });
    return Promise.race([answered, failed]).finally(() => clearTimeout(timer));
  };
  try {
    const ready = answer(loadMs);
    const request: Request = { gaze };
    port.postMessage(request);
    await ready;
  } catch (error) {
    close();
    throw error;
  }
  return {
    full: true,
    async see(frame) {
      const result = answer(answerMs);
      const { width, height } = frame;
      const pixels = frame.data.buffer;
      const request: Request = { pixels, width, height, at: performance.now() };
      port.postMessage(request, [pixels]);
      const data = await result;
      return "faces" in data ? data : undefined;
    },
    close,
  };
}

async function openBasic(): Promise<Detector> {
  const response = await fetch("/proctoring/classifier.dat");
  if (!response.ok) throw new Error("The face check did not load.");
  const cascade = await response.arrayBuffer();
  const detect = PicoFace(cascade, { initialsize: 0.15, rotation: [0, 30, 330], memory: 3 });
  return {
    full: false,
    see: async (frame) => ({ faces: (await detect(frame)).some(({ q }) => q > 30) ? 1 : 0 }),
    close: () => detect.terminate(),
  };
}

const open = { model: openModel, basic: openBasic };

/**
 * Old systems cannot run the model, and it can fail later too. A simple check for one face takes
 * over then.
 */
export async function openDetector(gaze: boolean, { model, basic } = open): Promise<Detector> {
  const fallBack = (error: unknown) => {
    console.warn("Using the basic face check.", error);
    return basic();
  };
  let current = await model(gaze).catch(fallBack);
  let closed = false;
  return {
    get full() {
      return current.full;
    },
    async see(frame) {
      // The model takes the picture with it, so the basic check starts with the next one.
      if (!current.full) return current.see(frame);
      return current.see(frame).catch(async (error: unknown) => {
        if (closed) return undefined;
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
