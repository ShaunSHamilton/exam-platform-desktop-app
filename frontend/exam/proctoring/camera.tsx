import { useEffect, useEffectEvent, useRef, useState } from "react";
import { FacePresence, watchFace } from "./face";

export function Camera({
  preview,
  detect,
  onLost,
  onStatus,
}: {
  preview: boolean;
  detect: boolean;
  onLost: () => void;
  onStatus: (component: "Camera" | "FaceDetection", working: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Starting camera…");
  const lost = useEffectEvent(onLost);
  const report = useEffectEvent(onStatus);

  useEffect(() => {
    const player = video.current!;
    const controller = new AbortController();
    const { signal } = controller;
    const presence = new FacePresence();
    let stream: MediaStream | undefined;
    function stop() {
      controller.abort();
      stream?.getTracks().forEach((track) => track.stop());
      player.srcObject = null;
    }
    function fail(message: string, component: "Camera" | "FaceDetection" = "Camera") {
      if (signal.aborted) return;
      stop();
      setError(message);
      report(component, false);
    }
    async function start() {
      setError("");
      setStatus("Starting camera…");
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = stream.getVideoTracks()[0]!;
      track.addEventListener(
        "ended",
        () => {
          if (presence.lost()) lost();
          fail("Camera disconnected.");
        },
        { signal },
      );
      player.srcObject = stream;
      await player.play();
      if (signal.aborted) return;
      setStatus(detect ? "Checking face…" : "Camera on");
      report("Camera", true);
      if (detect) {
        await watchFace(player, signal, (found) => {
          report("FaceDetection", true);
          const present = found && !track.muted;
          setStatus(present ? "Face detected" : "No face detected");
          if (presence.sample(present)) lost();
        }).catch(() => fail("Face check unavailable.", "FaceDetection"));
      }
    }
    queueMicrotask(() => {
      if (!signal.aborted) void start().catch(() => fail("Check camera access."));
    });
    return stop;
  }, [detect, retry]);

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
        <span role="status">{status}</span>
      )}
    </div>
  );
}
