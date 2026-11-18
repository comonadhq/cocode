const MIN_RECHECK_MS = 30 * 60 * 1_000;
const MAX_RECHECK_MS = 24 * 60 * 60 * 1_000;
const IDLE_RECHECK_DIVISOR = 12;
const MAX_IDLE_CHECKS_PER_SWEEP = 4;

interface BranchLookup {
  readonly key: string;
  readonly activityAtMs: number;
}

interface BranchRead {
  readonly startedAtMs: number;
  readonly activityAtMs: number;
  readonly found: boolean;
}

export function makeNoPullRequestRechecks() {
  const reads = new Map<string, BranchRead>();

  const select = (nowMs: number, branches: Iterable<BranchLookup>): ReadonlySet<string> => {
    const selected = new Set<string>();
    const due: Array<BranchLookup & { readonly startedAtMs: number }> = [];
    for (const branch of branches) {
      const previous = reads.get(branch.key);
      if (previous?.found === true) {
        selected.add(branch.key);
        continue;
      }
      const delay = Math.min(
        MAX_RECHECK_MS,
        Math.max(MIN_RECHECK_MS, (nowMs - branch.activityAtMs) / IDLE_RECHECK_DIVISOR),
      );
      if (
        previous !== undefined &&
        branch.activityAtMs <= previous.activityAtMs &&
        nowMs - previous.startedAtMs < delay
      ) {
        continue;
      }
      due.push({ ...branch, startedAtMs: previous?.startedAtMs ?? Number.NEGATIVE_INFINITY });
    }
    due.sort((left, right) =>
      left.startedAtMs === right.startedAtMs
        ? right.activityAtMs - left.activityAtMs
        : left.startedAtMs - right.startedAtMs,
    );
    for (const branch of due.slice(0, MAX_IDLE_CHECKS_PER_SWEEP)) selected.add(branch.key);
    return selected;
  };

  const begin = (nowMs: number, branch: BranchLookup) => {
    const reading = {
      startedAtMs: nowMs,
      activityAtMs: branch.activityAtMs,
      found: reads.get(branch.key)?.found ?? false,
    };
    reads.set(branch.key, reading);
    return (found: boolean): void => {
      if (reads.get(branch.key) === reading) reads.set(branch.key, { ...reading, found });
    };
  };

  const retain = (keys: { readonly has: (key: string) => boolean }): void => {
    for (const key of reads.keys()) if (!keys.has(key)) reads.delete(key);
  };

  return { select, begin, retain };
}
