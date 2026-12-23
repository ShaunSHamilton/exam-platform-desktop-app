import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Monitor, Proctoring, ProctorSignal } from "../model";
import { watchFaces, type Sample } from "./face";
import { GazeWatch } from "./vision/gaze";
import { FaceWatch, isVirtualCamera } from "./vision/watch";
import { nativeWait } from "./wait";

export type CameraSettings = {
  preview: boolean;
  faces: boolean;
  several: boolean;
  gaze?: Proctoring["gaze"];
  virtual?: Proctoring["virtualCamera"];
};

export function cameraSettings(config: Proctoring): CameraSettings | undefined {
  const faces =
    config.faceDetection === true || config.multipleFaces === true || config.gaze !== undefined;
  if (config.webcam !== true && !faces) return;
  return {
    preview: config.webcam === true,
    faces,
    several: config.multipleFaces === true,
    gaze: config.gaze,
    virtual: config.virtualCamera,
  };
}

const open = (deviceId?: string) =>
  navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, deviceId: deviceId ? { exact: deviceId } : undefined },
    audio: false,
  });
const close = (stream?: MediaStream) => stream?.getTracks().forEach((track) => track.stop());

/** The system may ask the candidate first, and they may not answer. */
const askingMs = 15_000;
const onlyVirtual = new Error("Virtual cameras are not allowed. Connect another camera.");

/** Opens the default camera, or the first real one that works if that is only software. */
export async function openCamera(
  virtual: CameraSettings["virtual"],
  signal: AbortSignal,
  onVirtual: (name: string) => void,
) {
  const streams: MediaStream[] = [];
  const closeAll = () => streams.forEach(close);
  /** Closes at once what opens after the camera is no longer wanted. */
  async function next(deviceId?: string) {
    signal.throwIfAborted();
    const stream = await open(deviceId);
    streams.push(stream);
    if (signal.aborted) closeAll();
    signal.throwIfAborted();
    return stream;
  }
  signal.addEventListener("abort", closeAll);
  try {
    const stream = await next();
    const name = stream.getVideoTracks()[0]!.label;
    if (!virtual || !isVirtualCamera(name)) return stream;
    onVirtual(name);
    if (virtual === "Detect") return stream;
    // Names can only be read while a camera is open.
    for (const { kind, label, deviceId } of await navigator.mediaDevices.enumerateDevices()) {
      if (kind !== "videoinput" || !deviceId || !label || isVirtualCamera(label)) continue;
      const real = await next(deviceId).catch(() => undefined);
      if (real && !isVirtualCamera(real.getVideoTracks()[0]!.label)) {
        close(stream);
        return real;
      }
      close(real);
    }
    throw onlyVirtual;
  } catch (error) {
    closeAll();
    throw error;
  }
}

function describe({ faces, problem }: Sample) {
  if (problem === "frozen") return "The camera picture does not change. Check your camera.";
  if (problem === "dark") return "The camera picture is dark. Uncover it or add light.";
  if (faces === 0) return "No face detected";
  return faces === 1 ? "Face detected" : "More than one face detected";
}

export function Camera({
  settings: { preview, faces, several, gaze, virtual },
  onSignal,
  onStatus,
}: {
  settings: CameraSettings;
  onSignal?: (signal: ProctorSignal) => void;
  onStatus?: (component: Monitor, working: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Starting camera…");
  const [full, setFull] = useState(true);
  // Kept when the camera restarts, so that a face that comes back is still noticed.
  const [watch] = useState(() => new FaceWatch());
  const awaySeconds = gaze?.awaySeconds;
  const eyes = useMemo(
    () => (awaySeconds ? new GazeWatch(awaySeconds * 1000) : undefined),
    [awaySeconds],
  );
  useEffect(() => {
    if (!eyes) return;
    const type = () => eyes.typed(performance.now());
    document.addEventListener("keydown", type, true);
    return () => document.removeEventListener("keydown", type, true);
  }, [eyes]);
  const signals = useEffectEvent((found: ProctorSignal[]) =>
    found.forEach((signal) => onSignal?.(signal)),
  );
  const report = useEffectEvent((component: Monitor, working: boolean) =>
    onStatus?.(component, working),
  );

  useEffect(() => {
    const player = video.current!;
    const controller = new AbortController();
    const { signal } = controller;
    let stream: MediaStream | undefined;
    let asking: ReturnType<typeof setTimeout> | undefined;
    function stop() {
      clearTimeout(asking);
      controller.abort();
      close(stream);
      player.srcObject = null;
    }
    function fail(message: string, component: Monitor = "Camera") {
      if (signal.aborted) return;
      stop();
      setError(message);
      report(component, false);
      if (faces) signals(watch.end(performance.now()));
    }
    async function start() {
      setError("");
      setStatus("Starting camera…");
      asking = setTimeout(() => {
        setStatus("Allow this app to use your camera.");
        report("Camera", false);
      }, askingMs);
      stream = await openCamera(virtual, signal, (name) =>
        signals([{ kind: "VirtualCamera", name, blocked: virtual === "Block" }]),
      );
      clearTimeout(asking);
      const track = stream.getVideoTracks()[0]!;
      track.addEventListener("ended", () => fail("Camera disconnected."), { signal });
      player.srcObject = stream;
      await player.play();
      if (signal.aborted) return;
      setStatus(faces ? "Checking face…" : "Camera on");
      report("Camera", true);
      if (!faces) return;
      await watchFaces(player, signal, nativeWait, eyes !== undefined, (sample) => {
        const { at, look, problem } = sample;
        const visible = track.muted ? 0 : sample.faces;
        report("FaceDetection", true);
        if (several || eyes) report("FaceModel", sample.full);
        setFull(sample.full);
        report("Camera", problem === undefined);
        setStatus(describe({ ...sample, faces: visible }));
        signals(watch.next(visible, at));
        if (eyes) signals(eyes.next(problem || !visible ? undefined : look, at));
      }).catch(() => fail("Face check unavailable.", "FaceDetection"));
    }
    queueMicrotask(() => {
      if (signal.aborted) return;
      void start().catch((cause: unknown) => {
        fail(cause === onlyVirtual ? onlyVirtual.message : "Check camera access.");
      });
    });
    return stop;
  }, [faces, several, virtual, retry, watch, eyes]);

  return (
    <div className="camera">
      <video
        ref={video}
        muted
        playsInline
        aria-label="Camera preview"
        hidden={!preview || !!error}
      />
      {error ? (
        <span role="alert">
          {error} <button onClick={() => setRetry(retry + 1)}>Retry</button>
        </span>
      ) : (
        <>
          <span role="status">{status}</span>
          {(several || gaze) && !full && (
            <span role="status">This computer can only check whether a face is there.</span>
          )}
        </>
      )}
    </div>
  );
}

/** Lets candidates fix their camera before the timer starts. */
export function CameraTest({ settings }: { settings: CameraSettings }) {
  const [shown, setShown] = useState(false);
  return (
    <details onToggle={({ currentTarget }) => setShown(currentTarget.open)}>
      <summary>Test your camera</summary>
      {shown && <Camera settings={{ ...settings, preview: true }} />}
    </details>
  );
}
