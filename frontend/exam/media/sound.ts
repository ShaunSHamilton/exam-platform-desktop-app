/** Who plays or records sound in the app right now. Monitoring does not listen meanwhile. */
const holds = new Set<symbol>();
const listeners = new Set<() => void>();

export const soundInUse = () => holds.size > 0;

/** Tells listeners at once, so that they let go of the microphone before it is needed. */
export function holdSound() {
  const hold = Symbol();
  holds.add(hold);
  if (holds.size === 1) listeners.forEach((listener) => listener());
  return () => {
    if (holds.delete(hold) && holds.size === 0) listeners.forEach((listener) => listener());
  };
}

export function onSoundUse(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
