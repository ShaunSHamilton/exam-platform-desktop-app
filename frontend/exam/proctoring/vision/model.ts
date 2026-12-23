import { FaceLandmarker } from "@mediapipe/tasks-vision";
import wasmLoader from "@mediapipe/tasks-vision/vision_wasm_module_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url";

/** Pixels go without their ImageData. WebKitGTK repeats old pictures when it is sent along. */
export type Request = { pixels: ArrayBuffer; width: number; height: number; at: number };
export type Response = { faces: number } | { ready: true } | { error: string };
type Port = {
  postMessage(response: Response): void;
  onmessage: ((event: MessageEvent<Request>) => void) | null;
};

async function open(canvas?: HTMLCanvasElement) {
  // The library loads this file differently in workers and pages, and only one of them works with
  // modules. It skips that when the file is already there.
  const loader: { default: unknown } = await import(/* @vite-ignore */ wasmLoader);
  Object.assign(self, { ModuleFactory: loader.default });
  return FaceLandmarker.createFromOptions(
    { wasmLoaderPath: "", wasmBinaryPath },
    {
      baseOptions: { modelAssetPath: "/proctoring/face_landmarker.task", delegate: "CPU" },
      runningMode: "VIDEO",
      numFaces: 3,
      canvas,
    },
  );
}

/** Loads the model and answers one picture at a time. */
export function serve(port: Port, canvas?: HTMLCanvasElement) {
  const fail = (error: unknown) => port.postMessage({ error: String(error) });
  const landmarker = open(canvas);
  landmarker.then(() => port.postMessage({ ready: true }), fail);
  port.onmessage = async ({ data }) => {
    try {
      const picture = new ImageData(new Uint8ClampedArray(data.pixels), data.width, data.height);
      const { faceLandmarks } = (await landmarker).detectForVideo(picture, data.at);
      port.postMessage({ faces: faceLandmarks.length });
    } catch (error) {
      fail(error);
    }
  };
}
