import { memo } from "react";
import { cn } from "~/lib/utils";

function formatCompactDiffCount(value: number): string {
  if (value < 1000) return String(value);
  const [scale, suffix] =
    value < 999_500
      ? ([1_000, "k"] as const)
      : value < 999_500_000
        ? ([1_000_000, "m"] as const)
        : ([1_000_000_000, "b"] as const);
  const rounded =
    value < 10 * scale ? Math.round(value / (scale / 10)) / 10 : Math.round(value / scale);
  return `${rounded}${suffix}`;
}

export const DiffStatLabel = memo(function DiffStatLabel(props: {
  additions: number;
  deletions: number;
  className?: string;
  layout?: "aligned" | "inline";
}) {
  const { additions, deletions, className, layout = "aligned" } = props;
  return (
    <span
      role="group"
      aria-label={`${additions} additions, ${deletions} deletions`}
      className={cn(
        layout === "inline"
          ? "inline-flex items-center gap-1 tabular-nums align-middle"
          : "inline-grid grid-cols-[4ch_4ch] gap-2 text-right tabular-nums align-middle",
        className,
      )}
    >
      <span aria-hidden="true" className="font-mono text-diff-addition-foreground">
        +{formatCompactDiffCount(additions)}
      </span>
      <span aria-hidden="true" className="font-mono text-diff-deletion-foreground">
        -{formatCompactDiffCount(deletions)}
      </span>
    </span>
  );
});
