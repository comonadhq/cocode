import { type ComponentPropsWithoutRef, type ReactNode, memo } from "react";

import { cn } from "../../../lib/utils";

const VIRTUALIZE_CLASS = {
  compact: "[content-visibility:auto] [contain-intrinsic-size:auto_72px]",
  tall: "[content-visibility:auto] [contain-intrinsic-size:auto_140px]",
} as const;

export type SharedContextRowVirtualize = keyof typeof VIRTUALIZE_CLASS;

export interface SharedContextRowProps extends Omit<ComponentPropsWithoutRef<"div">, "title"> {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly control?: ReactNode;
  readonly virtualize?: SharedContextRowVirtualize | undefined;
  readonly children?: ReactNode;
}

/**
 * Lightweight settings-row layout for Shared Context sections.
 * Avoids SettingsRow's per-row scope, permission, and server-config subscriptions.
 */
export const SharedContextRow = memo(function SharedContextRow({
  title,
  description,
  status,
  control,
  virtualize,
  children,
  className,
  ...rowProps
}: SharedContextRowProps) {
  return (
    <div
      {...rowProps}
      tabIndex={rowProps.tabIndex ?? -1}
      data-slot="settings-row"
      className={cn(
        "group/settings-row @container/settings-row rounded-xl px-3 sm:px-4 aria-disabled:opacity-64 aria-disabled:[&_*]:text-muted-foreground",
        children ? "pt-3 pb-1" : "py-3",
        virtualize === undefined ? undefined : VIRTUALIZE_CLASS[virtualize],
        className,
      )}
    >
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
          </div>
          {description ? (
            <p className="max-w-2xl text-pretty text-xs leading-normal text-muted-foreground">
              {description}
            </p>
          ) : null}
          {status ? <div className="pt-0.5 text-xs text-muted-foreground">{status}</div> : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end @min-[32rem]/settings-row:[&_[data-slot=select-trigger]]:min-w-40">
            {control}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
});
