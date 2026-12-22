import { Fragment, useId } from "react";
import { Player } from "../media/player";
import type { Field, Line } from "../model";
import { AnnotatedText, plainText } from "./annotations";
import { AnswerSelect } from "./selection";

type TextProps = { values: string[]; update: (index: number, text: string) => void };
const input = {
  autoComplete: "off",
  spellCheck: false,
  autoCapitalize: "off",
  autoCorrect: "off",
  dir: "auto",
};

export function Gaps({
  lines,
  wordBank,
  values,
  update,
}: TextProps & { lines: Line[]; wordBank?: string[] }) {
  let offset = 0;
  return (
    <div className="stack">
      {wordBank && (
        <ul className="bank">
          {wordBank.map((word, i) => (
            <li key={i}>
              <AnnotatedText>{word}</AnnotatedText>
            </li>
          ))}
        </ul>
      )}
      {lines.map(({ text, gaps, original }, i) => {
        const base = offset;
        offset += gaps.length;
        return (
          <div key={i} className="gap-line">
            {original && (
              <p>
                <AnnotatedText>{original}</AnnotatedText>
              </p>
            )}
            {text.split("___").map((part, j) => {
              const gap = gaps[j];
              const n = base + j;
              const label = `Blank ${n + 1}`;
              const options = gap?.options;
              const selected = options?.indexOf(values[n] ?? "");
              return (
                <Fragment key={j}>
                  <AnnotatedText>{part}</AnnotatedText>
                  {gap && (
                    <>
                      {gap.hint && (
                        <strong>
                          (<AnnotatedText>{gap.hint}</AnnotatedText>){" "}
                        </strong>
                      )}
                      {options ? (
                        <AnswerSelect
                          label={label}
                          options={options}
                          selected={selected === -1 ? undefined : selected}
                          onSelect={(index) =>
                            update(n, index === undefined ? "" : options[index]!)
                          }
                        />
                      ) : (
                        <input
                          {...input}
                          aria-label={label}
                          value={values[n] ?? ""}
                          onChange={(e) => update(n, e.target.value)}
                          maxLength={gap.letters}
                          style={
                            gap.letters
                              ? { width: `${gap.letters + 2}ch`, marginInlineStart: 0 }
                              : undefined
                          }
                        />
                      )}
                    </>
                  )}
                </Fragment>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function Fields({ fields, values, update }: TextProps & { fields: Field[] }) {
  const prefix = useId();
  return (
    <div className={fields.every((f) => f.image) ? "pictures" : "stack"}>
      {fields.map((field, i) => {
        const props = {
          ...input,
          id: `${prefix}-${i}`,
          value: values[i] ?? "",
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            update(i, e.target.value),
        };
        return (
          <div className="field" key={i}>
            {field.image && <img {...field.image} alt={plainText(field.image.alt)} />}
            <label htmlFor={props.id}>
              {field.label.split("**").map((part, j) =>
                j % 2 ? (
                  <strong key={j}>
                    <AnnotatedText>{part}</AnnotatedText>
                  </strong>
                ) : (
                  <AnnotatedText key={j}>{part}</AnnotatedText>
                ),
              )}
            </label>
            {field.audio && <Player clip={field.audio} label={plainText(field.label)} />}
            {field.multiline ? <textarea {...props} rows={2} /> : <input {...props} />}
          </div>
        );
      })}
    </div>
  );
}

export function Writing({
  values,
  update,
  minWords,
  maxWords,
}: TextProps & { minWords?: number; maxWords?: number }) {
  const text = values[0] ?? "";
  const count = text.match(/\S+/gu)?.length ?? 0;
  const description = useId();
  return (
    <div className="field">
      <textarea
        {...input}
        aria-label="Your answer"
        aria-describedby={description}
        value={text}
        rows={9}
        onChange={(e) => update(0, e.target.value)}
      />
      <span className="hint" id={description}>
        {count} {count === 1 ? "word" : "words"}
        {minWords !== undefined
          ? ` · Aim for ${minWords}${maxWords ? `–${maxWords}` : "+"}`
          : maxWords !== undefined && ` · Up to ${maxWords}`}
      </span>
    </div>
  );
}
