import { useId, useState } from "react";
import type { Task } from "../model";
import { Player } from "../media/player";

type SelectionProps = { choices: number[][]; update: (row: number, selection: number[]) => void };

export function Choices({
  rows,
  style,
  choices,
  update,
}: SelectionProps & Extract<Task, { kind: "choice" }>) {
  const prefix = useId();
  return (
    <div className={`stack choices ${style ?? ""}`}>
      {rows.map(({ label, audio, options, multiple, before, after }, i) => {
        const selected = choices[i] ?? [];
        return (
          <fieldset key={i} aria-label={label || `Choice ${i + 1}`}>
            {label && <legend>{label}</legend>}
            {audio && <Player clip={audio} label={label} />}
            <div className={typeof options[0] === "string" ? "options" : "pictures"}>
              {before && <span>{before}</span>}
              {options.map((option, j) => {
                const checked = selected.includes(j);
                return (
                  <label className="option" key={j}>
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name={`${prefix}-${i}`}
                      checked={checked}
                      onChange={() =>
                        update(
                          i,
                          !multiple
                            ? [j]
                            : checked
                              ? selected.filter((n) => n !== j)
                              : [...selected, j],
                        )
                      }
                    />
                    {typeof option === "string" ? <span>{option}</span> : <img {...option} />}
                  </label>
                );
              })}
              {after && <span>{after}</span>}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

export function Matching({
  rows,
  options,
  choices,
  update,
}: SelectionProps & Extract<Task, { kind: "match" }>) {
  const prefix = useId();
  return (
    <div className="stack">
      {rows.map(({ label, audio }, i) => (
        <div key={i} className="match">
          <label htmlFor={`${prefix}-${i}`}>{label}</label>
          {audio && <Player clip={audio} label={label} />}
          <select
            id={`${prefix}-${i}`}
            value={choices[i]?.[0] ?? ""}
            onChange={(e) => update(i, e.target.value === "" ? [] : [Number(e.target.value)])}
          >
            <option value="">—</option>
            {options.map((option, j) => (
              <option key={j} value={j}>
                {option}
              </option>
            ))}
          </select>
        </div>
      ))}
    </div>
  );
}

export function Ordering({
  items,
  order,
  update,
}: {
  items: string[];
  order?: number[];
  update: (order: number[]) => void;
}) {
  const positions = order ?? items.map((_, i) => i);
  const [announcement, announce] = useState("");
  function move(i: number, by: number) {
    if (i + by < 0 || i + by >= positions.length) return;
    const next = [...positions];
    next.splice(i + by, 0, ...next.splice(i, 1));
    announce(`${items[positions[i]!]} Position ${i + by + 1} of ${items.length}.`);
    update(next);
  }
  return (
    <div className="stack">
      <span className="sr-only" role="status">
        {announcement}
      </span>
      <ol className="ordering">
        {positions.map((index, i) => (
          <li key={index}>
            <span>
              {i + 1}. {items[index]}
            </span>
            <button
              aria-disabled={!i}
              aria-label={`Move ${items[index]} up`}
              onClick={() => move(i, -1)}
            >
              ↑
            </button>
            <button
              aria-disabled={i === items.length - 1}
              aria-label={`Move ${items[index]} down`}
              onClick={() => move(i, 1)}
            >
              ↓
            </button>
          </li>
        ))}
      </ol>
      {!order && <button onClick={() => update(positions)}>Keep this order</button>}
    </div>
  );
}
