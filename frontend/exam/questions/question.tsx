import type { Answer, Question, Task } from "../model";
import { Player, useMedia } from "../media/player";
import { Speaking } from "../media/speaking";
import { useSeconds } from "../time";
import { AnnotatedText, plainText } from "./annotations";
import { QuestionMarkdown } from "./markdown";
import { Choices, Matching, Ordering } from "./selection";
import { Gaps, Fields, Writing } from "./text";

type OnAnswer = (answer: Answer) => void;

function Control({ task, answer, onAnswer }: { task: Task; answer?: Answer; onAnswer: OnAnswer }) {
  const text = {
    values: answer?.kind === "text" ? answer.values : [],
    update(index: number, value: string) {
      const values = [...text.values];
      while (values.length < index) values.push("");
      values[index] = value;
      onAnswer({ kind: "text", values });
    },
  };
  const selection = {
    choices: answer?.kind === "choice" ? answer.choices : [],
    update(index: number, value: number[]) {
      const choices = [...selection.choices];
      while (choices.length < index) choices.push([]);
      choices[index] = value;
      onAnswer({ kind: "choice", choices });
    },
  };
  switch (task.kind) {
    case "choice":
      return <Choices {...task} {...selection} />;
    case "match":
      return <Matching {...task} {...selection} />;
    case "order":
      return (
        <Ordering
          items={task.items}
          order={answer?.kind === "order" ? answer.order : undefined}
          update={(order) => onAnswer({ kind: "order", order })}
        />
      );
    case "gaps":
      return <Gaps {...task} {...text} />;
    case "fields":
      return <Fields {...task} {...text} />;
    case "write":
      return <Writing {...task} {...text} />;
    case "speak":
      return <Speaking {...task} />;
    default:
      task satisfies never;
      return <p role="alert">Unsupported question type.</p>;
  }
}

function hasSpokenPassage({ task, sources }: Question) {
  return (
    task.kind === "speak" &&
    !task.readingSeconds &&
    task.turns.length === 1 &&
    !task.turns[0]?.audio &&
    sources?.every((source) => source.text && !source.audio && !source.images?.length)
  );
}

export function QuestionBody({ item, onAnswer }: { item: Question; onAnswer: OnAnswer }) {
  const { progress, captureState } = useMedia();
  const deadline = item.task.kind === "write" ? progress.readUntil : undefined;
  const reading = useSeconds(deadline);
  const awaitingPreparation =
    hasSpokenPassage(item) &&
    !progress.readUntil &&
    !progress.takes.length &&
    captureState !== "active";
  const sources = (deadline && !reading) || awaitingPreparation ? undefined : item.sources;
  return (
    <div className={`question-body ${sources?.length ? "split" : ""}`} lang={item.language}>
      {sources && (
        <div className="sources stack">
          {sources.map((source, i) => (
            <section key={i}>
              {source.title && (
                <h2 dir="auto">
                  <AnnotatedText>{source.title}</AnnotatedText>
                </h2>
              )}
              {source.images && (
                <div className="pictures">
                  {source.images.map((image, j) => (
                    <img key={j} {...image} alt={plainText(image.alt)} />
                  ))}
                </div>
              )}
              {source.text && <QuestionMarkdown>{source.text}</QuestionMarkdown>}
              {source.points && (
                <ul>
                  {source.points.map((point, j) => (
                    <li key={j}>
                      <AnnotatedText>{point}</AnnotatedText>
                    </li>
                  ))}
                </ul>
              )}
              {source.audio && <Player clip={source.audio} />}
            </section>
          ))}
        </div>
      )}
      {reading ? (
        <p role="timer" aria-live="polite">
          {reading}s to read
        </p>
      ) : (
        <Control task={item.task} answer={progress.answer} onAnswer={onAnswer} />
      )}
    </div>
  );
}
