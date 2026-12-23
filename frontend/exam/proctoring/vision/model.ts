import { FaceLandmarker, type FaceLandmarkerResult } from "@mediapipe/tasks-vision";
import { lookOf, type Look } from "./gaze";
import wasmLoader from "@mediapipe/tasks-vision/vision_wasm_module_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url";

/** Pixels go without their ImageData. WebKitGTK repeats old pictures when it is sent along. */
export type Picture = { pixels: ArrayBuffer; width: number; height: number; at: number };
export type Request = { gaze: boolean } | Picture;
/** With several faces it is not clear whose look it would be, so there is none. */
export type Seen = { faces: number; look?: Look };
export type Response = Seen | { ready: true } | { error: string };
type Port = {
  postMessage(response: Response): void;
  onmessage: ((event: MessageEvent<Request>) => void) | null;
};

async function open(gaze: boolean, canvas?: HTMLCanvasElement) {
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
      outputFacialTransformationMatrixes: gaze,
      outputFaceBlendshapes: gaze,
      canvas,
    },
  );
}

function look({
  faceLandmarks: { length },
  facialTransformationMatrixes: [matrix],
  faceBlendshapes: [shapes],
}: FaceLandmarkerResult) {
  if (length !== 1 || !matrix || !shapes) return;
  return lookOf(
    matrix.data,
    new Map(shapes.categories.map(({ categoryName, score }) => [categoryName, score])),
  );
}

/** Loads the model when told what to look for, then answers one picture at a time. */
export function serve(port: Port, canvas?: HTMLCanvasElement) {
  let landmarker: FaceLandmarker;
  port.onmessage = async ({ data }) => {
    try {
      if ("gaze" in data) {
        landmarker = await open(data.gaze, canvas);
        port.postMessage({ ready: true });
      } else {
        const picture = new ImageData(new Uint8ClampedArray(data.pixels), data.width, data.height);
        const result = landmarker.detectForVideo(picture, data.at);
        port.postMessage({ faces: result.faceLandmarks.length, look: look(result) });
      }
    } catch (error) {
      port.postMessage({ error: String(error) });
    }
  };
}
