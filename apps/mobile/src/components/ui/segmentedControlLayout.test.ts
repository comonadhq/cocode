import { expect, it } from "vite-plus/test";

import { segmentFrames, selectionFrame } from "./segmentedControlLayout";

it("[control:sync-segments-52144] borrows space for wide labels and tracks their edges in both directions", () => {
  const frames = segmentFrames(240, [40, 140, 30]);
  expect(frames).toEqual([
    { offset: 0, width: 50 },
    { offset: 50, width: 150 },
    { offset: 200, width: 40 },
  ]);
  expect(selectionFrame(frames, 0.5, false)).toEqual({ width: 100, translateX: 25 });
  expect(selectionFrame(frames, 1.5, true)).toEqual({ width: 95, translateX: -125 });
  expect(selectionFrame(frames, 3, false)).toEqual({ width: 40, translateX: 200 });
  expect(selectionFrame([], -1, true)).toEqual({ width: 0, translateX: 0 });
});

it("retains equal spacing until all labels report their new sizes and scales a crowded row", () => {
  expect(segmentFrames(0, [80, 160])).toEqual([]);
  expect(segmentFrames(240, [])).toEqual([]);
  const equal = [
    { offset: 0, width: 120 },
    { offset: 120, width: 120 },
  ];
  expect(segmentFrames(240, [undefined, 160])).toEqual(equal);
  expect(segmentFrames(240, [110, 50])).toEqual(equal);
  expect(segmentFrames(180, [80, 160])).toEqual([
    { offset: 0, width: 60 },
    { offset: 60, width: 120 },
  ]);
});
