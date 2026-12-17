import { useState } from "react";
import type { ExamApi } from "../exam/api";
import type { Paper } from "../exam/model";
import type { Statuses } from "../exam/navigation";
import { LoadPaper } from "../exam/paper";
import { ExamSession } from "../exam/session";
import { practiceApi } from "./service";

export function Practice({ onExit }: { onExit: () => void }) {
  const [api] = useState(() => practiceApi());
  return (
    <LoadPaper api={api} onExit={onExit}>
      {(paper) => <PracticePaper api={api} paper={paper} onExit={onExit} />}
    </LoadPaper>
  );
}

function PracticePaper({ api, paper, onExit }: { api: ExamApi; paper: Paper; onExit: () => void }) {
  const [deadline, setDeadline] = useState<number>();
  const [result, setResult] = useState<Statuses>();
  if (deadline && !result)
    return <ExamSession api={api} paper={paper} deadline={deadline} onFinish={setResult} />;
  const total = paper.sections.flatMap((s) => s.ids).length;
  return (
    <article className="summary">
      <img src="/logo.svg" alt="" width="44" height="44" />
      <h1>{result ? "Practice complete" : paper.title}</h1>
      <p>
        {result
          ? `${Object.values(result).filter((s) => s === "answered").length} of ${total} answered`
          : `${total} questions · ${paper.minutes} minutes`}
      </p>
      <dl>
        {paper.sections.map((s) => (
          <div key={s.title}>
            <dt>{s.title}</dt>
            <dd>
              {result && `${s.ids.filter((id) => result[id] === "answered").length} / `}
              {s.ids.length}
            </dd>
          </div>
        ))}
      </dl>
      {!result && (
        <p className="hint">Answers and recordings stay on this device until practice ends.</p>
      )}
      <footer>
        {result ? (
          <button className="primary" onClick={onExit}>
            Done
          </button>
        ) : (
          <>
            <button onClick={onExit}>Back</button>
            <button
              className="primary"
              onClick={() => setDeadline(performance.now() + paper.minutes * 60_000)}
            >
              Start practice
            </button>
          </>
        )}
      </footer>
    </article>
  );
}
