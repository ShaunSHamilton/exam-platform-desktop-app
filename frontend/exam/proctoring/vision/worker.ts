import "./offline";
import { FaceLandmarker } from "@mediapipe/tasks-vision";
import wasmLoaderPath from "@mediapipe/tasks-vision/vision_wasm_module_internal.js?url";
import wasmBinaryPath from "@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url";

export type Request = { frame: ImageData; at: number };
export type Response = { faces: number } | { ready: true } | { error: string };

const reply = (response: Response) => self.postMessage(response);
const fail = (error: unknown) => reply({ error: String(error) });

const landmarker = FaceLandmarker.createFromOptions(
  { wasmLoaderPath, wasmBinaryPath },
  {
    baseOptions: { modelAssetPath: "/proctoring/face_landmarker.task", delegate: "CPU" },
    runningMode: "VIDEO",
    numFaces: 3,
  },
);
landmarker.then(() => reply({ ready: true }), fail);

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const { faceLandmarks } = (await landmarker).detectForVideo(data.frame, data.at);
    reply({ faces: faceLandmarks.length });
  } catch (error) {
    fail(error);
  }
};
