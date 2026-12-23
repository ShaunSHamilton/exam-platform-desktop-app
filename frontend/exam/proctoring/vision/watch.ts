import type { ProctorSignal } from "../../model";

const lostMs = 2_000;
const neverSeenMs = 10_000;
const returnedMs = 1_000;
const severalMs = 1_500;
const aloneMs = 5_000;
const gapMs = 1_000;
const frozenMs = 10_000;
const darkLevel = 12;

type FaceSignal = Extract<ProctorSignal, { kind: "FaceLost" | "FaceReturned" | "MultipleFaces" }>;

/** Turns face counts into signals. Short gaps and glimpses are normal and stay unreported. */
export class FaceWatch {
  private seen = false;
  private lost = false;
  private absentSince?: number;
  private presentSince?: number;
  private several = false;
  private severalSince?: number;
  private aloneSince?: number;
  private most = 0;

  next(faces: number, now: number): FaceSignal[] {
    return [...this.presence(faces > 0, now), ...this.company(faces, now)];
  }

  /** The camera stopped, so nobody can be seen from now on. */
  end(now: number): FaceSignal[] {
    // What was only suspected has to be seen again after a break.
    this.presentSince = this.severalSince = this.aloneSince = undefined;
    this.several = false;
    this.most = 0;
    if (this.lost) return [];
    this.lost = true;
    this.absentSince ??= now;
    return [{ kind: "FaceLost" }];
  }

  private presence(present: boolean, now: number): FaceSignal[] {
    if (!present) {
      this.presentSince = undefined;
      this.absentSince ??= now;
      const limit = this.seen ? lostMs : neverSeenMs;
      if (this.lost || now - this.absentSince < limit) return [];
      this.lost = true;
      return [{ kind: "FaceLost" }];
    }
    this.seen = true;
    if (!this.lost) {
      this.absentSince = undefined;
      return [];
    }
    this.presentSince ??= now;
    if (now - this.presentSince < returnedMs) return [];
    const absentMs = Math.round(this.presentSince - (this.absentSince ?? this.presentSince));
    this.lost = false;
    this.absentSince = this.presentSince = undefined;
    return [{ kind: "FaceReturned", absentMs }];
  }

  private company(faces: number, now: number): FaceSignal[] {
    const alone = this.aloneSince === undefined ? 0 : now - this.aloneSince;
    if (alone >= (this.several ? aloneMs : gapMs)) {
      this.several = false;
      this.severalSince = undefined;
      this.most = 0;
    }
    if (faces < 2) {
      this.aloneSince ??= now;
      return [];
    }
    this.aloneSince = undefined;
    this.severalSince ??= now;
    this.most = Math.max(this.most, faces);
    if (this.several || now - this.severalSince < severalMs) return [];
    this.several = true;
    return [{ kind: "MultipleFaces", count: this.most }];
  }
}

export type PictureProblem = "dark" | "frozen";

/** Finds a covered camera, and one that keeps showing the same picture. */
export class PictureWatch {
  private last?: number;
  private sameSince = 0;

  next(
    { data }: Pick<ImageData, "data">,
    now: number,
  ): { fresh: boolean; problem?: PictureProblem } {
    let hash = 0;
    let light = 0;
    // Every 4th pixel. Real cameras have noise, so two pictures are never equal.
    for (let at = 0; at < data.length; at += 16) {
      const [red, green, blue] = [data[at]!, data[at + 1]!, data[at + 2]!];
      light += red * 0.3 + green * 0.6 + blue * 0.1;
      hash = (Math.imul(hash, 31) + ((red << 16) | (green << 8) | blue)) | 0;
    }
    const fresh = hash !== this.last;
    if (fresh) this.sameSince = now;
    this.last = hash;
    if (light / (data.length / 16) < darkLevel) return { fresh, problem: "dark" };
    return { fresh, problem: now - this.sameSince >= frozenMs ? "frozen" : undefined };
  }
}

const virtual =
  /virtual|obs[- ]?cam|manycam|snap camera|\bvcam|splitcam|camtwist|webcammax|altercam|youcam|dummy video|v4l2 ?loopback|unity video capture/i;

/** Software that can play any video as if it were a camera. Phones used as a camera are fine. */
export const isVirtualCamera = (name: string) => virtual.test(name);
