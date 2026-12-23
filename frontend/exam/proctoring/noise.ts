import type { ProctorSignal } from "../model";

export type NoiseSignal = Extract<ProctorSignal, { kind: "Noise" | "NoiseEnded" }>;
/** What one batch of sound held. The level is in dB below the loudest possible sound. */
export type Heard = { voiceMs: number; level: number; silent: boolean };

const windowMs = 2_000;
const quietMs = 10_000;
const voiceNeedMs = 1_000;
const loudNeedMs = 750;
const loudStep = 20;
const loudLeast = -50;
/** Even the quietest real sound is louder. Less means that the microphone was muted. */
const mutedLevel = -90;
/** Rooms change slowly, sounds do not. */
const floorRise = 0.5;

/** One sound that starts once there is enough of it, and ends after a while without any. */
class Stretch {
  private recent: { at: number; ms: number }[] = [];
  private since?: number;
  private last = 0;

  constructor(
    private readonly voice: boolean,
    private readonly needMs: number,
  ) {}

  get active() {
    return this.since !== undefined;
  }

  /** How much was heard in the last two seconds. */
  get recentMs() {
    return this.recent.reduce((sum, heard) => sum + heard.ms, 0);
  }

  add(ms: number, now: number): NoiseSignal[] {
    if (ms > 0) {
      this.recent.push({ at: now, ms });
      this.last = now;
    }
    this.recent = this.recent.filter(({ at }) => now - at < windowMs);
    if (this.since === undefined) {
      if (this.recentMs < this.needMs) return [];
      const [first] = this.recent;
      this.since = first!.at - first!.ms;
      return [{ kind: "Noise", voice: this.voice }];
    }
    return now - this.last < quietMs ? [] : this.end();
  }

  end(): NoiseSignal[] {
    const { since } = this;
    this.since = undefined;
    this.recent = [];
    if (since === undefined) return [];
    const durationMs = Math.round(this.last - since);
    return [{ kind: "NoiseEnded", voice: this.voice, durationMs }];
  }
}

/** Reports talking, and if asked other loud sounds, once at the start and once at the end. */
export class NoiseWatch {
  private readonly voice = new Stretch(true, voiceNeedMs);
  private readonly loud = new Stretch(false, loudNeedMs);
  private floor?: number;

  constructor(private readonly sounds: boolean) {}

  next({ voiceMs, level }: Heard, ms: number, now: number): NoiseSignal[] {
    const signals = this.voice.add(voiceMs, now);
    if (!this.sounds) return signals;
    // A muted microphone says nothing about how loud the room is.
    if (level < mutedLevel) return [...signals, ...this.loud.add(0, now)];
    const loud = level > Math.max((this.floor ?? level) + loudStep, loudLeast);
    this.floor = Math.min(level, (this.floor ?? level) + (floorRise * ms) / 1_000);
    // Talking is loud too, and is already reported.
    const talking = this.voice.recentMs >= voiceNeedMs / 2;
    const heard = loud && !talking && voiceMs < ms / 2 ? ms : 0;
    return [...signals, ...this.loud.add(heard, now)];
  }

  get talking() {
    return this.voice.active;
  }

  /** The app plays or records sound itself, so nothing is known for a while. */
  stop(): NoiseSignal[] {
    return [...this.voice.end(), ...this.loud.end()];
  }
}
