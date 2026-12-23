import { invoke } from "@tauri-apps/api/core";
import { availableMonitors, currentMonitor, primaryMonitor } from "@tauri-apps/api/window";
import { useEffect, useEffectEvent, useState } from "react";
import { nativeWait } from "./wait";

const checkMs = 2_000;

type Check = { count: number; mirrored: boolean; covered?: boolean };

/** Remembers the last report. One display without a mirror is the normal case, so it is not news. */
export class DisplayChanges {
  private last = "1 false";

  changed({ count, mirrored }: Check) {
    const next = `${count} ${mirrored}`;
    if (next === this.last) return false;
    this.last = next;
    return true;
  }
}

async function removable() {
  const [monitors, primary, current] = await Promise.all([
    availableMonitors(),
    primaryMonitor(),
    currentMonitor(),
  ]);
  if (monitors.length < 2) return [];
  return monitors.flatMap(({ name }) =>
    name?.startsWith("\\\\.\\DISPLAY") && name !== primary?.name && name !== current?.name
      ? [name]
      : [],
  );
}

export function Displays({
  allowDisable,
  onChange,
  onStatus,
}: {
  allowDisable: boolean;
  onChange: (count: number, mirrored: boolean) => void;
  onStatus: (working: boolean) => void;
}) {
  const [check, setCheck] = useState<Check>();
  const [failed, setFailed] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changes] = useState(() => new DisplayChanges());
  const change = useEffectEvent(onChange);
  const status = useEffectEvent(onStatus);

  useEffect(() => {
    let stopped = false;
    async function run() {
      const next = await invoke<Check>("check_displays").catch(() => undefined);
      const names = allowDisable && !disabled ? await removable().catch(() => []) : [];
      if (stopped) return;
      setFailed(!next?.count);
      setOptions(names);
      status(Boolean(next?.count) && next?.covered !== false);
      if (!next?.count) return;
      setCheck(next);
      if (changes.changed(next)) change(next.count, next.mirrored);
    }
    void (async () => {
      while (!stopped) {
        await run();
        await nativeWait(checkMs);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [allowDisable, disabled, changes]);

  async function adjust(name?: string) {
    setBusy(true);
    setError(false);
    try {
      if (name) {
        await invoke("disable_display", { name });
        setDisabled(true);
      } else await invoke("display_settings");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <span role="alert">Could not check displays.</span>;
  if (!check || (check.count === 1 && !check.mirrored)) return null;
  return (
    <div className="display-check">
      <span role="status">
        {check.count} displays detected.
        {check.mirrored && " Turn off mirroring."}
        {check.covered && !check.mirrored && " The others are covered."}
      </span>
      {check.covered === false && (
        <span role="alert">Could not cover a display. Disconnect it.</span>
      )}
      {allowDisable && (
        <>
          {options.map((name) => (
            <button key={name} disabled={busy} onClick={() => adjust(name)}>
              Disable {name.slice(4)} until exam ends
            </button>
          ))}
          <button disabled={busy} onClick={() => adjust()}>
            Display settings
          </button>
          {error && <span role="alert">Disconnect the extra display in system settings.</span>}
        </>
      )}
    </div>
  );
}
