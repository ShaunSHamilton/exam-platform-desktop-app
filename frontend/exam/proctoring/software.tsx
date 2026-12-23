import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useState } from "react";
import type { FoundSoftware, Proctoring, SoftwareCategory } from "../model";
import { nativeWait } from "./wait";

const checkMs = 15_000;
const startCheckMs = 5_000;

const labels: Record<SoftwareCategory, string> = {
  Meeting: "video calls",
  Chat: "chat apps",
  Recording: "screen recorders",
  RemoteControl: "remote control apps",
  Assistant: "AI assistants",
  HiddenWindow: "windows hidden from screenshots",
  VirtualMachine: "virtual machines",
  RemoteSession: "remote desktop sessions",
  Other: "other apps",
};

type Settings = NonNullable<Proctoring["software"]>;

const key = ({ category, app }: FoundSoftware) => `${category} ${app}`;
const names = (found: FoundSoftware[]) => [...new Set(found.map(({ app }) => app))].join(", ");
const check = () => invoke<FoundSoftware[]>("check_software");

/** Turns checks into starts and stops. An app has to be gone twice, so a restart is not news. */
export class SoftwareChanges {
  private running = new Map<string, { found: FoundSoftware; missed: boolean }>();

  next(found: FoundSoftware[]) {
    const changes: (FoundSoftware & { running: boolean })[] = [];
    const now = new Set(found.map(key));
    for (const software of found) {
      if (!this.running.has(key(software))) changes.push({ ...software, running: true });
      this.running.set(key(software), { found: software, missed: false });
    }
    for (const [id, entry] of this.running) {
      if (now.has(id)) continue;
      if (entry.missed) {
        this.running.delete(id);
        changes.push({ ...entry.found, running: false });
      } else entry.missed = true;
    }
    return changes;
  }
}

function useSoftware(
  everyMs: number,
  onCheck: (found: FoundSoftware[]) => void,
  onFail: () => void,
) {
  const checked = useEffectEvent(onCheck);
  const failed = useEffectEvent(onFail);
  useEffect(() => {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        const found = await check().catch(() => undefined);
        if (stopped) return;
        if (found) checked(found);
        else failed();
        await nativeWait(everyMs);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [everyMs]);
}

export function SoftwareNotice({ settings }: { settings: Settings }) {
  const [found, setFound] = useState<FoundSoftware[]>([]);
  useSoftware(startCheckMs, setFound, () => setFound([]));
  const watched = [...settings.watch.map((category) => labels[category]), ...(settings.apps ?? [])];
  return (
    <li>
      The app looks for {watched.join(", ")} while the exam runs.
      {settings.watch.includes("Meeting") &&
        " It reads window titles to find calls in a browser. Titles are not sent."}
      {found.length > 0 && (
        <strong role="alert">
          {" "}
          Found now: {names(found)}. {settings.mustClose ? "You cannot start until" : "Make sure"}{" "}
          {settings.mustClose ? "this is closed." : "to close this before you start."}
        </strong>
      )}
    </li>
  );
}

export function SoftwareWatch({
  onChange,
  onStatus,
}: {
  onChange: (change: FoundSoftware & { running: boolean }) => void;
  onStatus: (working: boolean) => void;
}) {
  const [changes] = useState(() => new SoftwareChanges());
  const [found, setFound] = useState<FoundSoftware[]>([]);
  useSoftware(
    checkMs,
    (next) => {
      setFound(next);
      onStatus(true);
      for (const change of changes.next(next)) onChange(change);
    },
    () => onStatus(false),
  );
  return found.length > 0 && <span role="status">Running: {names(found)}.</span>;
}
