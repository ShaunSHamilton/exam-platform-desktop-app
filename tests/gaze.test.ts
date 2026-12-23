import { expect, test } from "bun:test";
import {
  GazeWatch,
  lookOf,
  type GazeSignal,
  type Look,
} from "../frontend/exam/proctoring/vision/gaze";

const step = 250;
const screen: Look = { yaw: 4, pitch: 10 };
const left: Look = { yaw: 45, pitch: 10 };
const down: Look = { yaw: 4, pitch: 50 };
const up: Look = { yaw: 4, pitch: -25 };

/** Looks for a number of seconds each, after the first ten seconds on the screen. */
function gaze(looks: [Look | undefined, number][], typing = false, start = screen, awayMs = 4_000) {
  const watch = new GazeWatch(awayMs);
  let now = 0;
  const found: [number, GazeSignal][] = [];
  for (const [look, seconds] of [[start, 10] as const, ...looks]) {
    for (let i = 0; i < seconds * 4; i++, now += step) {
      if (typing && i % 8 === 0) watch.typed(now);
      found.push(
        ...watch.next(look, now).map((signal) => [now / 1000 - 10, signal] as [number, GazeSignal]),
      );
    }
  }
  return found;
}

test("a long look away is reported when it gets too long and when it ends", () => {
  expect(
    gaze([
      [screen, 5],
      [left, 8],
      [screen, 3],
    ]),
  ).toEqual([
    [9.5, { kind: "GazeAway", direction: "Left", repeated: false }],
    [14.25, { kind: "GazeReturned", awayMs: 7750 }],
  ]);
  expect(gaze([[up, 6]])).toEqual([[4.5, { kind: "GazeAway", direction: "Up", repeated: false }]]);
});

test("short looks, noise, blinks and gaps are not reported", () => {
  expect(
    gaze([
      [left, 3],
      [screen, 60],
      [left, 3],
      [screen, 60],
    ]),
  ).toEqual([]);
  expect(
    gaze([
      [left, 0.25],
      [screen, 1],
      [left, 0.25],
      [screen, 30],
    ]),
  ).toEqual([]);
  // Nothing is known while the face is gone, so the time does not count.
  expect(
    gaze([
      [left, 2],
      [undefined, 20],
      [left, 2],
      [screen, 5],
    ]),
  ).toEqual([]);
  const blinking = Array.from(
    { length: 8 },
    () =>
      [
        [left, 0.25],
        [undefined, 0.75],
      ] as [Look | undefined, number][],
  );
  expect(gaze(blinking.flat())).toEqual([]);
});

test("the reported time leaves out what is not known", () => {
  expect(
    gaze([
      [left, 6],
      [undefined, 30],
      [left, 2],
      [undefined, 30],
      [screen, 3],
    ]),
  ).toEqual([
    [expect.any(Number), { kind: "GazeAway", direction: "Left", repeated: false }],
    [expect.any(Number), { kind: "GazeReturned", awayMs: 7000 }],
  ]);
});

test("a long look is not counted again as many short ones", () => {
  const found = gaze([
    [left, 25],
    [screen, 3],
    [left, 2],
    [screen, 3],
    [left, 2],
    [screen, 5],
  ]);
  expect(found.map(([, { kind }]) => kind)).toEqual(["GazeAway", "GazeReturned"]);
});

test("many short looks to the same side are reported", () => {
  const looks = Array.from(
    { length: 8 },
    () =>
      [
        [left, 3],
        [screen, 3],
      ] as [Look, number][],
  ).flat();
  expect(gaze(looks)[0]?.[1]).toEqual({ kind: "GazeAway", direction: "Left", repeated: true });
});

test("looking from one side to another is one long look", () => {
  const found = gaze([
    [left, 3],
    [up, 3],
    [screen, 3],
  ]);
  expect(found.map(([, signal]) => signal)).toMatchObject([
    { kind: "GazeAway", direction: "Up", repeated: false },
    { kind: "GazeReturned" },
  ]);
});

test("short looks add up for higher limits too", () => {
  const looks = Array.from(
    { length: 10 },
    () =>
      [
        [left, 12],
        [screen, 8],
      ] as [Look, number][],
  );
  const found = gaze(looks.flat(), false, screen, 20_000);
  expect(found[0]?.[1]).toEqual({ kind: "GazeAway", direction: "Left", repeated: true });
});

test("looking at the keyboard while typing is fine, and without typing it is not", () => {
  expect(
    gaze(
      [
        [down, 20],
        [screen, 5],
      ],
      true,
    ),
  ).toEqual([]);
  expect(gaze([[down, 20]])).toEqual([
    [4.5, { kind: "GazeAway", direction: "Down", repeated: false }],
  ]);
});

test("the center is learned, but only within limits, and follows slowly", () => {
  const aside: Look = { yaw: 18, pitch: 20 };
  expect(gaze([[aside, 60]], false, aside)).toEqual([]);
  // Starting the exam with a look at notes does not make them the center.
  const notes: Look = { yaw: 60, pitch: 10 };
  expect(gaze([[notes, 10]], false, notes)[0]?.[1]).toMatchObject({ kind: "GazeAway" });
});

test("eyes that hold the screen cancel out a turned head", () => {
  // Measured on two paintings that look at the viewer with a turned head.
  const matrix = (yaw: number, pitch: number) => {
    const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
    const column = [Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)];
    return [1, 0, 0, 0, 0, 1, 0, 0, ...column, 0, 0, 0, 0, 1];
  };
  const eyes = (scores: Record<string, number>) => new Map(Object.entries(scores));
  const held = lookOf(matrix(-17, 14), eyes({ eyeLookOutLeft: 0.7, eyeLookInRight: 0.7 }))!;
  expect(Math.abs(held.yaw)).toBeLessThan(6);
  expect(Math.round(held.pitch)).toBe(14);
  const turned = lookOf(matrix(-34, 11), eyes({ eyeLookOutLeft: 0.96, eyeLookInRight: 0.92 }))!;
  expect(Math.abs(turned.yaw)).toBeLessThan(8);
  expect(
    lookOf(matrix(-34, 0), eyes({ eyeLookInLeft: 0.8, eyeLookOutRight: 0.8 }))!.yaw,
  ).toBeLessThan(-50);
  expect(lookOf(matrix(0, 0), eyes({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.8 }))).toBeUndefined();
});
