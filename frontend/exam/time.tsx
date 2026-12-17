import { useEffect, useState } from "react";

export function useSeconds(deadline?: number) {
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const timer = setInterval(() => {
      const now = performance.now();
      setNow(Math.ceil((deadline - now) / 1000));
      if (now >= deadline) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [deadline]);
  return deadline ? Math.max(0, Math.ceil((deadline - performance.now()) / 1000)) : 0;
}

export function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function Countdown({
  deadline,
  onExpire,
}: {
  deadline: number;
  onExpire: (expired: boolean) => void;
}) {
  const left = useSeconds(deadline);
  useEffect(() => {
    if (!left) onExpire(true);
  }, [left, onExpire]);
  return (
    <span className="countdown" role="timer" aria-label="Time remaining">
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M10 5v5l3 2" />
      </svg>
      {clock(left)}
    </span>
  );
}
