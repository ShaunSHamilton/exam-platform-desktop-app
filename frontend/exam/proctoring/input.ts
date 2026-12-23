import type { RestrictedInput } from "../model";

const cooldownMs = 1000;

type Keys = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">;

export function restrictedKey({ key, ctrlKey, metaKey }: Keys): RestrictedInput | undefined {
  if (key === "PrintScreen") return "PrintScreen";
  if ((ctrlKey || metaKey) && key.toLowerCase() === "p") return "Print";
}

export function watchInput(
  target: Document,
  block: boolean,
  onInput: (input: RestrictedInput, blocked: boolean) => void,
) {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const last = new Map<RestrictedInput, number>();
  const report = (event: Event, input: RestrictedInput) => {
    const blocked = block && input !== "PrintScreen";
    if (blocked) event.preventDefault();
    const now = performance.now();
    if (now - (last.get(input) ?? -Infinity) < cooldownMs) return;
    last.set(input, now);
    onInput(input, blocked);
  };
  for (const [type, input] of [
    ["copy", "Copy"],
    ["cut", "Cut"],
    ["paste", "Paste"],
    ["contextmenu", "ContextMenu"],
  ] as const) {
    target.addEventListener(type, (event) => report(event, input), options);
  }
  target.addEventListener(
    "beforeinput",
    (event) => {
      if (event.inputType === "insertFromDrop") report(event, "Paste");
    },
    options,
  );
  target.addEventListener(
    "keydown",
    (event) => {
      const input = restrictedKey(event);
      if (input && input !== "PrintScreen") report(event, input);
    },
    options,
  );
  target.addEventListener(
    "keyup",
    (event) => {
      if (restrictedKey(event) === "PrintScreen") report(event, "PrintScreen");
    },
    options,
  );
  return () => controller.abort();
}
