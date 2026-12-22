import { useId, useState } from "react";
import type { Task } from "../model";
import { Player } from "../media/player";
import { AnnotatedText, plainText } from "./annotations";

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
          <fieldset key={i} aria-label={plainText(label) || `Choice ${i + 1}`}>
            {label && (
              <legend>
                <AnnotatedText>{label}</AnnotatedText>
              </legend>
            )}
            {audio && <Player clip={audio} label={plainText(label)} />}
            <div className={typeof options[0] === "string" ? "options" : "pictures"}>
              {before && (
                <span>
                  <AnnotatedText>{before}</AnnotatedText>
                </span>
              )}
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
                    {typeof option === "string" ? (
                      <span>
                        <AnnotatedText>{option}</AnnotatedText>
                      </span>
                    ) : (
                      <img {...option} alt={plainText(option.alt)} />
                    )}
                  </label>
                );
              })}
              {after && (
                <span>
                  <AnnotatedText>{after}</AnnotatedText>
                </span>
              )}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

// Native options cannot display ruby. Keep the same indices and empty choice
// for both controls so adding readings never changes the saved answer.
export function AnswerSelect({
  label,
  options,
  selected,
  onSelect,
}: {
  label: string;
  options: string[];
  selected?: number;
  onSelect: (index?: number) => void;
}) {
  const name = useId();
  if (options.some((option) => /<ruby>/i.test(option))) {
    return (
      <span className="annotated-options" role="radiogroup" aria-label={label}>
        {["—", ...options].map((option, i) => {
          const index = i === 0 ? undefined : i - 1;
          return (
            <label className="option" key={i}>
              <input
                type="radio"
                name={name}
                aria-label={index === undefined ? "No answer" : undefined}
                value={index ?? ""}
                checked={selected === index}
                onChange={() => onSelect(index)}
              />
              <span>
                <AnnotatedText>{option}</AnnotatedText>
              </span>
            </label>
          );
        })}
      </span>
    );
  }
  return (
    <select
      aria-label={label}
      value={selected ?? ""}
      onChange={(e) => onSelect(e.target.value === "" ? undefined : Number(e.target.value))}
    >
      <option value="">—</option>
      {options.map((option, i) => (
        <option key={i} value={i}>
          {option}
        </option>
      ))}
    </select>
  );
}

export function Matching({
  rows,
  options,
  choices,
  update,
}: SelectionProps & Extract<Task, { kind: "match" }>) {
  return (
    <div className="stack">
      {rows.map(({ label, audio }, i) => (
        <fieldset key={i} className="match">
          <legend>
            <AnnotatedText>{label}</AnnotatedText>
          </legend>
          {audio && <Player clip={audio} label={plainText(label)} />}
          <AnswerSelect
            label={plainText(label) || `Match ${i + 1}`}
            options={options}
            selected={choices[i]?.[0]}
            onSelect={(index) => update(i, index === undefined ? [] : [index])}
          />
        </fieldset>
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
    announce(`${plainText(items[positions[i]!]!)} Position ${i + by + 1} of ${items.length}.`);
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
              {i + 1}. <AnnotatedText>{items[index]!}</AnnotatedText>
            </span>
            <button
              aria-disabled={!i}
              aria-label={`Move ${plainText(items[index]!)} up`}
              onClick={() => move(i, -1)}
            >
              ↑
            </button>
            <button
              aria-disabled={i === items.length - 1}
              aria-label={`Move ${plainText(items[index]!)} down`}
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
