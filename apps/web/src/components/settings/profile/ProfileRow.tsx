import { type LoadFailure, PROFILE_LABELS } from "@cocode/client-runtime/relay";
import { resolveMarkedText } from "@cocode/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CircleAlertIcon, CopyIcon } from "lucide-react";
import { type ComponentPropsWithoutRef, type ReactNode, useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "../itemRows";

export function ProfileRow({
  icon,
  title,
  titleId,
  side,
  children,
  ...rowProps
}: Omit<ComponentPropsWithoutRef<"div">, "title" | "className"> & {
  readonly icon: ReactNode;
  readonly title: string;
  readonly titleId?: string;
  readonly side?: ReactNode;
}) {
  return (
    <div {...rowProps} className={ITEM_ROW_CLASSNAME}>
      <div className="flex items-start gap-3 sm:items-center">
        <span
          aria-hidden
          className="flex h-5 shrink-0 items-center text-muted-foreground [&_svg]:size-4"
        >
          {icon}
        </span>
        <div className={cn(ITEM_ROW_INNER_CLASSNAME, "min-w-0 flex-1")}>
          <div className="min-w-0 space-y-1 text-xs text-muted-foreground wrap-anywhere">
            <h3 id={titleId} className="text-sm font-medium text-foreground">
              <bdi>{title}</bdi>
            </h3>
            {children}
          </div>
          {side ? <div className="shrink-0">{side}</div> : null}
        </div>
      </div>
    </div>
  );
}

export function RetryButton({
  size = "xs",
  busy,
  disabled = false,
  onRetry,
}: {
  readonly size?: "xs" | "sm";
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  return (
    <Button
      size={size}
      variant="outline"
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy}
      onClick={() => {
        if (!busy) onRetry();
      }}
    >
      {m(PROFILE_LABELS.page.retry)}
    </Button>
  );
}

export function CopyButton({ value, label }: { readonly value: string; readonly label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => copyToClipboard(value)}>
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        {label}
      </Button>
      <span role="status" className="sr-only">
        {isCopied ? gt`Copied` : null}
      </span>
    </>
  );
}

export function ProblemRow({
  title,
  detail = null,
  traceId = null,
  ...retry
}: {
  readonly title: string;
  readonly detail?: string | null;
  readonly traceId?: string | null;
} & Parameters<typeof RetryButton>[0]) {
  const m = useMessages();
  return (
    <ProfileRow
      role="alert"
      icon={<CircleAlertIcon />}
      title={title}
      side={
        <div className="flex flex-wrap items-center gap-2">
          {traceId === null ? null : (
            <CopyButton value={traceId} label={m(PROFILE_LABELS.page.copyTraceId)} />
          )}
          <RetryButton {...retry} />
        </div>
      }
    >
      {detail === null ? null : <p>{detail}</p>}
    </ProfileRow>
  );
}

export function LoadFailureRow({
  failure,
  ...retry
}: { readonly failure: LoadFailure } & Parameters<typeof RetryButton>[0]) {
  const m = useMessages();
  return (
    <ProblemRow title={resolveMarkedText(failure.text, m)} traceId={failure.traceId} {...retry} />
  );
}

export function useFailedUntilAnswered(refresh: "idle" | "running" | "failed"): boolean {
  const [failed, setFailed] = useState(false);
  const isFailed = refresh === "running" ? failed : refresh === "failed";
  if (isFailed !== failed) setFailed(isFailed);
  return isFailed;
}
