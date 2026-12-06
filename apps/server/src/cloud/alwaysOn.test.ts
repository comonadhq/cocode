import { describe, expect, it } from "vite-plus/test";

import { classifyAlwaysOn, recordUptime, type UptimeHistory } from "./alwaysOn.ts";

const SLOT = 5 * 60_000;
const DAY = 288;
const NOW_SLOT = 600_000;
const NOW = NOW_SLOT * SLOT;

const history = (answered: ReadonlyArray<number>): UptimeHistory => ({
  since: NOW_SLOT - DAY * answered.length,
  slots: answered
    .flatMap((count, day) =>
      Array.from({ length: count }, (_, index) => NOW_SLOT - 1 - DAY * day - index),
    )
    .toSorted((left, right) => left - right),
});

describe("classifyAlwaysOn", () => {
  it.each([
    { name: "a server back after two days off", answered: [288, 0, 0], expected: false },
    { name: "the 22 hour boundary", answered: [264, 264, 263], expected: true },
    { name: "one day below the boundary twice", answered: [263, 263, 288], expected: false },
    { name: "one measured day", answered: [288], expected: undefined },
    { name: "two measured days that disagree", answered: [288, 0], expected: undefined },
  ])("$name", ({ answered, expected }) => {
    expect(classifyAlwaysOn(history(answered), NOW)).toBe(expected);
  });

  it("[control:post-140-always-on] builds a history that classifies from recorded checks", () => {
    let awake = recordUptime(null, 0);
    for (let slot = 1; slot <= DAY * 2; slot++) awake = recordUptime(awake, slot * SLOT);
    expect(recordUptime(awake, DAY * 2 * SLOT + 1)).toBe(awake);
    expect(classifyAlwaysOn(awake, (DAY * 2 - 1) * SLOT)).toBeUndefined();
    expect(classifyAlwaysOn(awake, DAY * 2 * SLOT)).toBe(true);
    expect(classifyAlwaysOn(awake, DAY * 3 * SLOT)).toBe(true);
    expect(classifyAlwaysOn(awake, DAY * 4 * SLOT)).toBe(false);
    expect(recordUptime(awake, DAY * 6 * SLOT).slots).toEqual([DAY * 6]);
  });
});
