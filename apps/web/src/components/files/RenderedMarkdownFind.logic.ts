export interface FindMatch {
  readonly row: number;
  readonly occurrence: number;
}

export interface FindSearch {
  readonly indexed: readonly number[] | null;
  readonly measured: ReadonlyMap<number, number>;
  readonly active: FindMatch | null;
}

export const EMPTY_FIND_SEARCH: FindSearch = {
  indexed: null,
  measured: new Map(),
  active: null,
};

const knownCountAt = (search: FindSearch, row: number) =>
  search.measured.get(row) ?? search.indexed?.[row];

export const findCountAt = (search: FindSearch, row: number) => knownCountAt(search, row) ?? 0;

function firstMatchFrom(search: FindSearch, from: FindMatch, rowCount: number): FindMatch | null {
  if (rowCount === 0) return null;
  const start = from.row < rowCount ? from : { row: 0, occurrence: 0 };
  for (let step = 0; step <= rowCount; step++) {
    const row = (start.row + step) % rowCount;
    const occurrence = step === 0 ? start.occurrence : 0;
    if (occurrence < findCountAt(search, row)) return { row, occurrence };
  }
  return null;
}

export function stepFindMatch(
  search: FindSearch,
  direction: 1 | -1,
  rowCount: number,
): FindMatch | null {
  const { active } = search;
  if (!active) return firstMatchFrom(search, { row: 0, occurrence: 0 }, rowCount);
  const occurrence = active.occurrence + direction;
  if (occurrence >= 0 && occurrence < findCountAt(search, active.row)) {
    return { row: active.row, occurrence };
  }
  for (let step = 1; step <= rowCount; step++) {
    const row = (((active.row + direction * step) % rowCount) + rowCount) % rowCount;
    const count = findCountAt(search, row);
    if (count > 0) return { row, occurrence: direction > 0 ? 0 : count - 1 };
  }
  return null;
}

export function withActiveFindMatch(
  search: FindSearch,
  from: FindMatch,
  rowCount: number,
  counted: boolean,
): FindSearch {
  const { active } = search;
  if (!active) {
    return counted ? { ...search, active: firstMatchFrom(search, from, rowCount) } : search;
  }
  const count = active.row < rowCount ? knownCountAt(search, active.row) : 0;
  if (count === undefined || active.occurrence < count || (count === 0 && !counted)) return search;
  return {
    ...search,
    active:
      count > 0
        ? { row: active.row, occurrence: count - 1 }
        : firstMatchFrom(search, { row: active.row + 1, occurrence: 0 }, rowCount),
  };
}
