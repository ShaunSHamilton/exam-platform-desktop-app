export type ProctorSignal =
  | { kind: "WindowFocus"; focused: boolean }
  | { kind: "QuestionNavigation"; toQuestionId: string }
  | { kind: "QuestionSubmission" }
  | { kind: "FaceLost" }
  | { kind: "FaceReturned"; absentMs: number }
  | { kind: "MultipleFaces"; count: number }
  | { kind: "VirtualCamera"; name: string; blocked: boolean }
  | { kind: "GazeAway"; direction: Direction; repeated: boolean }
  | { kind: "GazeReturned"; awayMs: number }
  | { kind: "Noise"; voice: boolean }
  | { kind: "NoiseEnded"; voice: boolean; durationMs: number }
  | { kind: "WindowState"; minimized: boolean }
  | { kind: "RestrictedInput"; input: RestrictedInput; blocked: boolean }
  | { kind: "Interval" }
  | { kind: "ConnectionLost"; offlineMs: number }
  | { kind: "Suspended"; durationMs: number }
  | { kind: "MonitoringStatus"; component: Monitor; working: boolean }
  | { kind: "Displays"; count: number; mirrored: boolean }
  | ({ kind: "Software"; running: boolean } & FoundSoftware);
/** As the candidate sees it. */
export type Direction = "Left" | "Right" | "Up" | "Down";
export type FoundSoftware = { category: SoftwareCategory; app: string };
export type SoftwareCategory =
  | "Meeting"
  | "Chat"
  | "Recording"
  | "RemoteControl"
  | "Assistant"
  | "HiddenWindow"
  | "VirtualMachine"
  | "RemoteSession"
  | "Other";
export type Monitor =
  | "Screenshots"
  | "ExamWindow"
  | "ContentProtection"
  | "Displays"
  | "Camera"
  | "FaceDetection"
  | "FaceModel"
  | "Microphone"
  | "Software";
export type RestrictedInput = "Copy" | "Cut" | "Paste" | "ContextMenu" | "Print" | "PrintScreen";
export type ProctorEvent = ProctorSignal & { questionId: string; at: number };
export type Proctoring = {
  events?: Exclude<ProctorSignal["kind"], "Interval">[];
  webcam?: boolean;
  faceDetection?: boolean;
  multipleFaces?: boolean;
  virtualCamera?: "Detect" | "Block";
  gaze?: { awaySeconds: number };
  microphone?: "Voice" | "Sound";
  screenshots?: {
    triggers: ProctorSignal["kind"][];
    maxWidth: number;
    maxHeight: number;
    intervalSeconds?: number;
    awaySeconds?: number;
    required?: boolean;
    allDisplays?: boolean;
  };
  monitors?: "Detect" | "AllowDisable" | "Block";
  restrictedInput?: "Detect" | "Block";
  focusedApp?: boolean;
  contentProtection?: boolean;
  software?: { watch: SoftwareCategory[]; apps?: string[]; mustClose?: boolean };
};

export type Section = { title: string; ids: string[] };
export type Paper = {
  title: string;
  sections: Section[];
  finishLabel: string;
  proctoring?: Proctoring;
  statuses?: Record<string, Completion>;
  labels?: Record<string, string>;
};
export type Picture = { src: string; alt: string };
export type Clip = { src: string; plays: number };
export type Source = {
  title?: string;
  text?: string;
  points?: string[];
  images?: Picture[];
  audio?: Clip;
};

export type Gap = { hint?: string; letters?: number; options?: string[] };
export type Line = { text: string; gaps: Gap[]; original?: string };
export type Field = { label: string; audio?: Clip; image?: Picture; multiline?: boolean };
export type Choice = {
  label: string;
  audio?: Clip;
  options: (string | Picture)[];
  multiple?: boolean;
  before?: string;
  after?: string;
};
export type Turn = {
  audio?: Clip;
  preparationSeconds?: number;
} & (
  | { answerSeconds: number; targetSeconds?: never }
  | { targetSeconds: number; answerSeconds?: never }
);

export type Task =
  | { kind: "gaps"; lines: Line[]; wordBank?: string[] }
  | { kind: "fields"; fields: Field[] }
  | { kind: "choice"; rows: Choice[]; style?: "tiles" | "inline" | "strike" | "highlight" }
  | { kind: "match"; rows: { label: string; audio?: Clip }[]; options: string[] }
  | { kind: "order"; items: string[] }
  | { kind: "write"; minWords?: number; maxWords?: number; readSeconds?: number }
  | { kind: "speak"; turns: Turn[]; readingSeconds?: number };

export type Question = {
  id: string;
  prompt: string;
  language?: string;
  sources?: Source[];
  task: Task;
};

export type Answer =
  | { kind: "text"; values: string[] }
  | { kind: "choice"; choices: number[][] }
  | { kind: "order"; order: number[] };

export type Progress = {
  answer?: Answer;
  plays: Record<string, number>;
  takes: ("recorded" | "passed")[];
  readUntil?: number;
};
export type Delivery = { item: Question; progress: Progress };
export type Completion = "empty" | "partial" | "answered";

function fieldCount(task: Extract<Task, { kind: "fields" | "gaps" | "write" }>) {
  if (task.kind === "gaps") return task.lines.reduce((n, line) => n + line.gaps.length, 0);
  return task.kind === "fields" ? task.fields.length : 1;
}

export function completion(task: Task, { answer, takes }: Progress): Completion {
  if (task.kind === "speak") {
    return count(takes.filter((t) => t === "recorded").length, task.turns.length);
  }
  if (!answer) return "empty";
  if (task.kind === "order") return answer.kind === "order" ? "answered" : "empty";
  const total = "rows" in task ? task.rows.length : fieldCount(task);
  const filled =
    answer.kind === "text"
      ? answer.values.filter((v) => v.trim()).length
      : answer.kind === "choice"
        ? answer.choices.filter((v) => v.length).length
        : 0;
  return count(filled, total);
}

function count(filled: number, total: number): Completion {
  return filled === 0 ? "empty" : filled === total ? "answered" : "partial";
}
