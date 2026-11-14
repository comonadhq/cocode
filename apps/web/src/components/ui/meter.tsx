import { cn } from "~/lib/utils";

const MAX_READABLE_SEGMENTS = 10;

const TEXT = {
  neutral: "text-foreground",
  warning: "text-warning-foreground",
  error: "text-destructive-foreground",
} as const;

const FILL = {
  neutral: "bg-foreground/72",
  warning: "bg-warning",
  error: "bg-destructive",
} as const;

export type MeterTone = keyof typeof FILL;

export function Meter({
  label,
  value,
  max,
  text,
  tone = "neutral",
  segmented = false,
}: {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly text: string;
  readonly tone?: MeterTone;
  readonly segmented?: boolean;
}) {
  const shown = Math.min(Math.max(value, 0), max);
  return (
    <div data-slot="meter" className="flex w-full max-w-sm flex-col gap-1.5">
      <span className={cn("text-xs tabular-nums", TEXT[tone])}>{text}</span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={shown}
        aria-valuetext={text}
        className="flex h-1.5 gap-1"
      >
        {segmented && max <= MAX_READABLE_SEGMENTS ? (
          Array.from({ length: max }, (_, index) => (
            <span
              key={index}
              className={cn("flex-1 rounded-full", index < shown ? FILL[tone] : "bg-muted")}
            />
          ))
        ) : (
          <span className="flex-1 overflow-hidden rounded-full bg-muted">
            {shown === 0 ? null : (
              <span
                data-slot="meter-fill"
                className={cn("block h-full rounded-full", FILL[tone])}
                style={{ width: `${(shown / max) * 100}%` }}
              />
            )}
          </span>
        )}
      </div>
    </div>
  );
}
