import type { Direction, ProctorSignal } from "../../model";

/** Where the eyes point relative to the camera, in degrees. Left and down are positive. */
export type Look = { yaw: number; pitch: number };
export type GazeSignal = Extract<ProctorSignal, { kind: "GazeAway" | "GazeReturned" }>;

const degrees = 180 / Math.PI;
/** How far the eyes turn at a full score. Eyes that hold the camera cancel out a turned head. */
const eyeRange = { yaw: 30, pitch: 25 };

/**
 * Head and eyes only mean something together: people turn their head and keep reading. Closed eyes
 * give no answer.
 */
export function lookOf(matrix: ArrayLike<number>, eyes: ReadonlyMap<string, number>) {
  const score = (name: string) => eyes.get(name) ?? 0;
  const both = (left: string, right: string) => (score(left) + score(right)) / 2;
  if (both("eyeBlinkLeft", "eyeBlinkRight") > 0.5) return;
  const [x = 0, y = 0, z = 1] = [matrix[8], matrix[9], matrix[10]];
  const left = both("eyeLookOutLeft", "eyeLookInRight");
  const right = both("eyeLookInLeft", "eyeLookOutRight");
  const down = both("eyeLookDownLeft", "eyeLookDownRight");
  const up = both("eyeLookUpLeft", "eyeLookUpRight");
  return {
    yaw: Math.atan2(x, z) * degrees + (left - right) * eyeRange.yaw,
    pitch: Math.asin(-y / Math.hypot(x, y, z)) * degrees + (down - up) * eyeRange.pitch,
  } satisfies Look;
}

const smoothed = 5;
const learnSamples = 40;
const adapt = 0.005;
/** A baseline further out would let someone start the exam looking at their notes. */
const limits = { yaw: [-20, 20], pitch: [-15, 25] } as const;
const enter = { Left: 35, Right: 35, Up: 25, Down: 30 };
const leave = { Left: 25, Right: 25, Up: 15, Down: 20 };
const returnedMs = 1_000;
const typingMs = 3_000;
const unknownMs = 1_000;
/** Many short looks count too, once they add up to this many times the single limit. */
const repeatedFactor = 4;
/** How far back short looks count, also as a multiple of the single limit. */
const windowFactor = 15;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
const clamp = (value: number, [low, high]: readonly [number, number]) =>
  Math.min(high, Math.max(low, value));

/** Reports looks away from the screen that last, or that keep coming back to the same side. */
export class GazeWatch {
  private recent: Look[] = [];
  private learned: Look[] = [];
  private center?: Look;
  private direction?: Direction;
  /** When the last look was, unless nothing is known since. */
  private known?: number;
  private unknownSince?: number;
  private awayFor = 0;
  private backFor = 0;
  private reported = false;
  private typedAt = Number.NEGATIVE_INFINITY;
  private glances: { direction: Direction; at: number; ms: number }[] = [];

  constructor(private readonly awayMs: number) {}

  typed(now: number) {
    this.typedAt = now;
  }

  /** Without a look, for example during a blink or without a face, no time counts at all. */
  next(look: Look | undefined, now: number): GazeSignal[] {
    if (!look) {
      this.unknownSince ??= this.known ?? now;
      this.known = undefined;
      return [];
    }
    const gap = now - (this.unknownSince ?? this.known ?? now);
    const elapsed = this.known === undefined || gap > unknownMs ? 0 : gap;
    this.known = now;
    this.unknownSince = undefined;
    if (gap > unknownMs) {
      this.recent = [];
      this.backFor = 0;
      if (!this.reported) this.direction = undefined;
    }
    this.recent = [...this.recent, look].slice(-smoothed);
    const yaw = median(this.recent.map((recent) => recent.yaw));
    const pitch = median(this.recent.map((recent) => recent.pitch));
    if (!this.center) {
      this.learn({ yaw, pitch });
      return [];
    }
    const direction = this.side({ yaw: yaw - this.center.yaw, pitch: pitch - this.center.pitch });
    // Many people look at the keyboard while they type.
    if (!direction || (direction === "Down" && now - this.typedAt < typingMs)) {
      if (!direction) this.follow({ yaw, pitch });
      return this.returned(elapsed);
    }
    return this.away(direction, elapsed, now);
  }

  private learn(look: Look) {
    this.learned.push(look);
    if (this.learned.length < learnSamples) return;
    this.center = {
      yaw: clamp(median(this.learned.map(({ yaw }) => yaw)), limits.yaw),
      pitch: clamp(median(this.learned.map(({ pitch }) => pitch)), limits.pitch),
    };
  }

  /** People shift in their seat during a long exam. */
  private follow({ yaw, pitch }: Look) {
    const center = this.center!;
    this.center = {
      yaw: clamp(center.yaw + (yaw - center.yaw) * adapt, limits.yaw),
      pitch: clamp(center.pitch + (pitch - center.pitch) * adapt, limits.pitch),
    };
  }

  private side({ yaw, pitch }: Look): Direction | undefined {
    const over: [Direction, number][] = [
      ["Left", yaw],
      ["Right", -yaw],
      ["Down", pitch],
      ["Up", -pitch],
    ];
    const limit = (side: Direction) => (side === this.direction ? leave : enter)[side];
    return over
      .filter(([side, angle]) => angle > limit(side))
      .sort(([a, x], [b, y]) => y / limit(b) - x / limit(a))[0]?.[0];
  }

  private away(direction: Direction, elapsed: number, now: number): GazeSignal[] {
    this.backFor = 0;
    if (this.reported) {
      this.direction = direction;
      this.awayFor += elapsed;
      return [];
    }
    // Looking from one side to another is still looking away.
    if (this.direction) this.awayFor += elapsed;
    else this.awayFor = elapsed = 0;
    this.direction = direction;
    this.glances = this.glances.filter(({ at }) => now - at < this.awayMs * windowFactor);
    this.glances.push({ direction, at: now, ms: elapsed });
    const total = this.glances
      .filter((glance) => glance.direction === direction)
      .reduce((sum, { ms }) => sum + ms, 0);
    const repeated = this.awayFor < this.awayMs;
    if (repeated && total < this.awayMs * repeatedFactor) return [];
    this.reported = true;
    this.glances = [];
    return [{ kind: "GazeAway", direction, repeated }];
  }

  private returned(elapsed: number): GazeSignal[] {
    this.direction = undefined;
    if (!this.reported) return [];
    this.backFor += elapsed;
    if (this.backFor < returnedMs) return [];
    this.reported = false;
    return [{ kind: "GazeReturned", awayMs: Math.round(this.awayFor) }];
  }
}
