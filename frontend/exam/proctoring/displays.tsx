import { invoke } from "@tauri-apps/api/core";
import { availableMonitors, currentMonitor, primaryMonitor } from "@tauri-apps/api/window";
import { useEffect, useEffectEvent, useState } from "react";

export function Displays({
  allowDisable,
  onStatus,
}: {
  allowDisable: boolean;
  onStatus: (working: boolean) => void;
}) {
  const [count, setCount] = useState<number>();
  const [options, setOptions] = useState<string[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = useEffectEvent(onStatus);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function check() {
      try {
        const monitors = await availableMonitors();
        const names: string[] = [];
        if (allowDisable && !disabled && monitors.length > 1) {
          const [primary, current] = await Promise.all([primaryMonitor(), currentMonitor()]);
          for (const { name } of monitors) {
            if (
              name?.startsWith("\\\\.\\DISPLAY") &&
              name !== primary?.name &&
              name !== current?.name
            )
              names.push(name);
          }
        }
        if (stopped) return;
        setCount(monitors.length);
        setOptions(names);
        status(monitors.length > 0);
      } catch {
        if (stopped) return;
        setCount(0);
        status(false);
      }
      if (!stopped) timer = window.setTimeout(check, 3000);
    }
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [allowDisable, disabled]);

  async function change(name?: string) {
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

  if (count === 0) return <span role="alert">Could not check displays.</span>;
  if (!count || count === 1) return null;
  return (
    <div className="display-check">
      <span role="status">{count} displays detected.</span>
      {allowDisable && (
        <>
          {options.map((name) => (
            <button key={name} disabled={busy} onClick={() => change(name)}>
              Disable {name.slice(4)} until exam ends
            </button>
          ))}
          <button disabled={busy} onClick={() => change()}>
            Display settings
          </button>
          {error && <span role="alert">Disconnect the extra display in system settings.</span>}
        </>
      )}
    </div>
  );
}
