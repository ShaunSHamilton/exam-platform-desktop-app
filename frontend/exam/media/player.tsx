import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { ExamApi } from "../api";
import type { Clip, Progress } from "../model";

export type Playback = { id: string; kind: "loading" | "prompt" | "review" };
export type CaptureState = "idle" | "requesting" | "active";

type MediaSession = {
  api: ExamApi;
  id: string;
  progress: Progress;
  active: Playback | null;
  activate: React.Dispatch<React.SetStateAction<Playback | null>>;
  expired: boolean;
  captureState: CaptureState;
  capture: (state: CaptureState) => void;
  spend: (src: string, count: number) => void;
  settle: (part: "recorded" | "passed") => void;
};

export const MediaContext = createContext<MediaSession | null>(null);

export function useMedia() {
  const media = useContext(MediaContext);
  if (!media) throw new Error("Missing question media session");
  return { ...media, capturing: media.captureState !== "idle" };
}

export function Player({ clip, label = "recording" }: { clip: Clip; label?: string }) {
  const { api, id, progress, active, activate, capturing, spend } = useMedia();
  const playerId = useId();
  const player = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  const remaining = clip.plays - (progress.plays[clip.src] ?? 0);
  const [error, setError] = useState("");
  const [fraction, setFraction] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const playing = active?.id === playerId;

  useEffect(() => {
    const audio = player.current!;
    return () => {
      request.current?.abort();
      if (!audio.hasAttribute("src") && !request.current) return;
      audio.pause();
      URL.revokeObjectURL(audio.src);
      audio.removeAttribute("src");
      audio.load();
      activate((current) => (current?.id === playerId ? null : current));
    };
  }, [activate, playerId]);

  function stop() {
    request.current?.abort();
    request.current = null;
    setBlocked(false);
    const audio = player.current;
    if (!audio) return;
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute("src");
    audio.load();
    activate(null);
    setFraction(0);
  }

  async function play() {
    const audio = player.current!;
    if (request.current || active || capturing || (!blocked && remaining <= 0)) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    try {
      if (!blocked) {
        activate({ id: playerId, kind: "loading" });
        const grant = await api.play(id, clip.src, controller.signal);
        if (controller.signal.aborted) return;
        spend(clip.src, clip.plays - grant.remaining);
        audio.src = URL.createObjectURL(grant.audio);
      }
      activate({ id: playerId, kind: "prompt" });
      await audio.play();
      setBlocked(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === "NotAllowedError" && audio.src) {
        request.current = null;
        activate(null);
        setBlocked(true);
        setError("Press Play again to start audio.");
      } else {
        stop();
        setError("Could not play audio. Try again.");
      }
    }
  }

  return (
    <div className="player">
      <audio
        ref={player}
        onTimeUpdate={(e) => {
          const audio = e.currentTarget;
          if (audio.duration) setFraction(audio.currentTime / audio.duration);
        }}
        onEnded={stop}
        onError={() => {
          stop();
          setError("Could not play audio. Try again.");
        }}
      />
      <button
        type="button"
        aria-busy={playing}
        aria-label={`${playing ? "Playing" : "Play"} ${label}`}
        disabled={capturing || !!active || (!blocked && remaining <= 0)}
        onClick={play}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path fill="currentColor" d="M3 1v14l12-7z" />
        </svg>
        {playing ? "Playing" : "Play"}
      </button>
      <progress aria-label="Playback" value={fraction} />
      <span aria-live="polite">
        {blocked ? "Ready" : `${remaining} ${remaining === 1 ? "play" : "plays"} left`}
      </span>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function RecordedAnswer({ part }: { part: number }) {
  const { api, id, active, activate } = useMedia();
  const playerId = useId();
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (active?.id !== playerId) player.current?.pause();
  }, [active, playerId]);
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let src: string | undefined;
    void api
      .recording(id, part, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setUrl(src);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [api, id, part]);

  return (
    <div className="take">
      <span>Answer {part + 1}</span>
      {failed ? (
        <span role="alert">Playback unavailable.</span>
      ) : (
        url && (
          <audio
            ref={player}
            aria-label={`Answer ${part + 1}`}
            controls
            src={url}
            onError={() => setFailed(true)}
            onPlay={() => activate({ id: playerId, kind: "review" })}
            onPause={() => activate((current) => (current?.id === playerId ? null : current))}
          />
        )
      )}
    </div>
  );
}
