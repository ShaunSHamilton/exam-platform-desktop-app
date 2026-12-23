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
/** Some kinds of software cannot be looked for on some systems. Those are missing. */
type Check = { found: FoundSoftware[]; missing: SoftwareCategory[] };
const check = () => invoke<Check>("check_software");

/** Turns checks into starts and stops. An app has to be gone twice, so a restart is not news. */
export class SoftwareChanges {
  private running = new Map<string, { found: FoundSoftware; missed: boolean }>();

  next({ found, missing }: Check) {
    const changes: (FoundSoftware & { running: boolean })[] = [];
    const now = new Set(found.map(key));
    for (const software of found) {
      if (!this.running.has(key(software))) changes.push({ ...software, running: true });
      this.running.set(key(software), { found: software, missed: false });
    }
    for (const [id, entry] of this.running) {
      if (now.has(id) || missing.includes(entry.found.category)) continue;
      if (entry.missed) {
        this.running.delete(id);
        changes.push({ ...entry.found, running: false });
      } else entry.missed = true;
    }
    return changes;
  }
}

function useSoftware(everyMs: number, onCheck: (result?: Check) => void) {
  const checked = useEffectEvent(onCheck);
  useEffect(() => {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        const result = await check().catch(() => undefined);
        if (stopped) return;
        checked(result);
        await nativeWait(everyMs);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [everyMs]);
}

const environments: SoftwareCategory[] = ["VirtualMachine", "RemoteSession"];

function advice(found: FoundSoftware[], mustClose?: boolean) {
  const inside = found.filter(({ category }) => environments.includes(category));
  const apps = found.filter((software) => !inside.includes(software));
  return [
    apps.length > 0 && `Close ${names(apps)}${mustClose ? " to start the exam." : "."}`,
    inside.length > 0 &&
      `This computer looks like a virtual or remote one: ${names(inside)}. ${
        mustClose ? "Use another computer for this exam." : "This will be reported."
      }`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function SoftwareNotice({ settings }: { settings: Settings }) {
  const [result, setResult] = useState<Check>();
  const [failed, setFailed] = useState(false);
  useSoftware(startCheckMs, (next) => {
    setResult(next);
    setFailed(!next);
  });
  const watched = [...settings.watch.map((category) => labels[category]), ...(settings.apps ?? [])];
  return (
    <li>
      The app looks for {watched.join(", ")} now and during the exam. Before the exam, nothing it
      finds is sent.
      {settings.watch.includes("Meeting") &&
        " It reads window titles to find calls in a browser. Titles are never sent."}
      {failed && <strong role="alert"> The app could not check what is running.</strong>}
      {result && result.missing.length > 0 && (
        <span role="status">
          {" "}
          It cannot look for {result.missing.map((category) => labels[category]).join(", ")} on this
          computer.
        </span>
      )}
      {result && result.found.length > 0 && (
        <strong role="alert"> {advice(result.found, settings.mustClose)}</strong>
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
  useSoftware(checkMs, (result) => {
    onStatus(result?.missing.length === 0);
    if (!result) return;
    setFound(result.found);
    for (const change of changes.next(result)) onChange(change);
  });
  return found.length > 0 && <span role="status">Running: {names(found)}.</span>;
}
