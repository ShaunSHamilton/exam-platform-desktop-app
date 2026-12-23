import { expect, test } from "bun:test";
import { NoiseWatch, type Heard } from "../frontend/exam/proctoring/noise";

const batch = 256;
const quiet: Heard = { voiceMs: 0, level: -70, silent: false };
const talk: Heard = { voiceMs: 200, level: -25, silent: false };
const word: Heard = { voiceMs: 120, level: -35, silent: false };
const bang: Heard = { voiceMs: 48, level: -15, silent: false };

function listen(parts: [Heard, number][], sounds = false) {
  const watch = new NoiseWatch(sounds);
  let now = 0;
  return parts.flatMap(([heard, batches]) =>
    Array.from({ length: batches }, () => {
      now += batch;
      return watch.next(heard, batch, now);
    }).flat(),
  );
}

test("talking is reported once it lasts, and again when it stayed quiet for long", () => {
  expect(
    listen([
      [quiet, 20],
      [talk, 20],
      [quiet, 10],
      [talk, 20],
      [quiet, 60],
    ]),
  ).toEqual([
    { kind: "Noise", voice: true },
    { kind: "NoiseEnded", voice: true, durationMs: 49 * batch + talk.voiceMs },
  ]);
});

test("a cough, single words and loud sounds are not talking", () => {
  expect(
    listen([
      [quiet, 20],
      [talk, 3],
      [quiet, 20],
      [word, 2],
      [quiet, 20],
    ]),
  ).toEqual([]);
  expect(
    listen([
      [quiet, 20],
      [bang, 40],
      [quiet, 60],
    ]),
  ).toEqual([]);
});

test("loud sounds are reported only when asked for, and against the usual level", () => {
  expect(
    listen(
      [
        [quiet, 20],
        [bang, 5],
        [quiet, 60],
      ],
      true,
    ),
  ).toEqual([
    { kind: "Noise", voice: false },
    { kind: "NoiseEnded", voice: false, durationMs: 5 * batch },
  ]);
  const fan: Heard = { voiceMs: 0, level: -30, silent: false };
  expect(listen([[fan, 200]], true)).toEqual([]);
  expect(
    listen(
      [
        [quiet, 20],
        [bang, 1],
        [quiet, 20],
      ],
      true,
    ),
  ).toEqual([]);
  // Talking is loud too, but reported only as talking.
  expect(
    listen(
      [
        [quiet, 20],
        [talk, 20],
      ],
      true,
    ),
  ).toEqual([{ kind: "Noise", voice: true }]);
});

test("a loud sound right after talking is reported too", () => {
  expect(
    listen(
      [
        [quiet, 20],
        [talk, 20],
        [bang, 20],
      ],
      true,
    ),
  ).toEqual([
    { kind: "Noise", voice: true },
    { kind: "Noise", voice: false },
  ]);
});

test("a pause ends what was heard and starts over", () => {
  const watch = new NoiseWatch(true);
  for (let i = 1; i < 10; i++) watch.next(talk, batch, i * batch);
  expect(watch.stop()).toMatchObject([{ kind: "NoiseEnded", voice: true }]);
  expect([watch.stop(), watch.next(talk, batch, 60_000)]).toEqual([[], []]);
  // A few words before a pause and a few after it are not one long talk.
  watch.next(talk, batch, 60_256);
  watch.next(talk, batch, 60_512);
  watch.stop();
  expect([60_768, 61_024].flatMap((now) => watch.next(talk, batch, now))).toEqual([]);
});

test("the usual noise of a room is not loud after the microphone was muted", () => {
  const muted: Heard = { voiceMs: 0, level: -100, silent: true };
  const fan: Heard = { voiceMs: 0, level: -40, silent: false };
  expect(
    listen(
      [
        [muted, 40],
        [fan, 40],
      ],
      true,
    ),
  ).toEqual([]);
  expect(
    listen(
      [
        [fan, 40],
        [muted, 400],
        [fan, 40],
      ],
      true,
    ),
  ).toEqual([]);
  // Muted for most of a batch, but not all of it.
  const partly = { ...muted, silent: false };
  expect(
    listen(
      [
        [partly, 1],
        [fan, 40],
      ],
      true,
    ),
  ).toEqual([]);
});
