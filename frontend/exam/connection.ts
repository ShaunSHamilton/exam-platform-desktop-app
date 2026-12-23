import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";

type Connection = { online: boolean; offlineMs: number };

export function useConnection(onRestored?: (offlineMs: number) => void) {
  const [online, setOnline] = useState(true);
  const restored = useEffectEvent((offlineMs: number) => onRestored?.(offlineMs));
  useEffect(() => {
    let stopped = false;
    let changed = false;
    const listener = listen<Connection>("connection-changed", ({ payload }) => {
      if (stopped) return;
      changed = true;
      setOnline(payload.online);
      if (payload.online) restored(payload.offlineMs);
    });
    void listener
      .then(() => invoke<Connection>("connection"))
      .then((now) => {
        if (!stopped && !changed) setOnline(now.online);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
      void listener.then((off) => off()).catch(() => undefined);
    };
  }, []);
  return online;
}
