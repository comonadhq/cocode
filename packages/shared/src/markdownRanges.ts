export type MarkdownRange = readonly [start: number, end: number];

/**
 * Whether an offset is inside any `[start, end)` range, in one pass over the ranges. They must be
 * sorted by start (they may nest or overlap), and each call's offset at or after the last one's.
 */
export function ascendingRangeLookup(
  ranges: ReadonlyArray<MarkdownRange>,
): (offset: number) => boolean {
  let next = 0;
  let reach = 0;
  return (offset) => {
    while (next < ranges.length) {
      const range = ranges[next];
      if (!range || range[0] > offset) break;
      reach = Math.max(reach, range[1]);
      next++;
    }
    return offset < reach;
  };
}
