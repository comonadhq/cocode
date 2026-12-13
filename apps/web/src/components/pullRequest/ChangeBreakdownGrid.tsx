import { formatDiffCount } from "@cocode/client-runtime/diff-count";
import type { PullRequestChangeBreakdown } from "@cocode/contracts";

const KIND_LABELS = [
  ["code", "Code"],
  ["tests", "Tests"],
  ["mocks", "Mocks"],
  ["generated", "Generated"],
  ["docs", "Docs"],
] as const satisfies ReadonlyArray<
  readonly [keyof NonNullable<PullRequestChangeBreakdown>, string]
>;

type DiffTotals = { additions: number; deletions: number };

export function ChangeBreakdownGrid({
  breakdown,
  total,
}: {
  breakdown: NonNullable<PullRequestChangeBreakdown>;
  total?: DiffTotals;
}) {
  return (
    <div className="grid grid-cols-[auto_auto_auto] justify-start gap-x-4 gap-y-1 py-0.5 font-mono tabular-nums">
      {KIND_LABELS.map(([kind, label]) => {
        const { additions, deletions } = breakdown[kind];
        return additions === 0 && deletions === 0 ? null : (
          <BreakdownRow key={kind} label={label} additions={additions} deletions={deletions} />
        );
      })}
      {total ? (
        <>
          <div className="col-span-3 border-t border-border" />
          <BreakdownRow label="Total" additions={total.additions} deletions={total.deletions} />
        </>
      ) : null}
    </div>
  );
}

function BreakdownRow({ label, additions, deletions }: DiffTotals & { label: string }) {
  return (
    <>
      <span className="font-sans">
        {label} <span className="sr-only">{`${additions} additions, ${deletions} deletions`}</span>
      </span>
      <span aria-hidden="true" className="text-right text-diff-addition-foreground">
        +{formatDiffCount(additions)}
      </span>
      <span aria-hidden="true" className="text-right text-diff-deletion">
        -{formatDiffCount(deletions)}
      </span>
    </>
  );
}
