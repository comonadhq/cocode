import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

const contextChipVariants = cva(
  "inline-flex h-[1.41em] max-w-full items-center gap-[0.33em] rounded-[0.5em] border px-[0.5em] align-middle font-medium text-[0.86em] leading-none [--context-chip-ink:var(--context-chip-accent)] [&_svg]:block [&_svg]:size-[1.17em] [&_svg]:shrink-0 [&_svg]:self-center [button&,a&,[data-popup-open]&]:cursor-pointer [button&,a&]:transition-colors [button&,a&]:motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground disabled:cursor-default redesign:h-auto redesign:gap-[0.2em] redesign:rounded-sm redesign:border-0 redesign:bg-transparent redesign:px-0 redesign:align-baseline redesign:text-[1em] redesign:leading-[normal] redesign:text-(--context-chip-ink) redesign:[--document-icon-stroke:var(--context-chip-ink)] redesign:[&_svg]:size-[1em] redesign:focus-visible:outline-current redesign:[button:enabled&,a&]:hover:bg-transparent",
  {
    defaultVariants: { kind: "neutral" },
    variants: {
      kind: {
        neutral:
          "border-border/70 bg-accent/40 text-foreground [--context-chip-accent:currentColor]",
        image: "[--context-chip-accent:var(--context-chip-image)]",
        video: "[--context-chip-accent:var(--context-chip-video)]",
        file: "[--context-chip-accent:var(--context-chip-file)]",
        mention: "[--context-chip-accent:var(--context-chip-mention)]",
        terminal: "[--context-chip-accent:var(--context-chip-terminal)]",
        element: "[--context-chip-accent:var(--context-chip-element)]",
        "preview-annotation": "[--context-chip-accent:var(--context-chip-preview-annotation)]",
        "review-comment": "[--context-chip-accent:var(--context-chip-review-comment)]",
        "pull-request": "[--context-chip-accent:var(--context-chip-pull-request)]",
        "pr-open": "[--context-chip-accent:var(--context-chip-pr-open)]",
        "pr-draft": "[--context-chip-accent:var(--context-chip-pr-draft)]",
        "pr-merged": "[--context-chip-accent:var(--context-chip-pr-merged)]",
        "pr-closed": "[--context-chip-accent:var(--context-chip-pr-closed)]",
        skill: "[--context-chip-accent:var(--context-chip-skill)]",
        thread: "[--context-chip-accent:var(--context-chip-thread)]",
        environment: "[--context-chip-accent:var(--context-chip-environment)]",
        citation: "[--context-chip-accent:var(--context-chip-citation)]",
        "doc-pdf": "[--context-chip-accent:var(--context-chip-doc-pdf)]",
        "doc-word": "[--context-chip-accent:var(--context-chip-doc-word)]",
        "doc-spreadsheet": "[--context-chip-accent:var(--context-chip-doc-spreadsheet)]",
        "doc-slides": "[--context-chip-accent:var(--context-chip-doc-slides)]",
        "doc-epub": "[--context-chip-accent:var(--context-chip-doc-epub)]",
      },
      shape: {
        inline: "",
        bubble:
          "h-auto w-64 gap-2 rounded-xl border-border bg-message px-3 py-2 text-sm leading-normal text-message-foreground redesign:rounded-2xl redesign:border-0 redesign:bg-message redesign:px-3 redesign:py-2 redesign:text-sm redesign:text-message-foreground",
      },
      state: {
        unresolved:
          "border-dashed redesign:data-[state=unresolved]:[--context-chip-accent:currentColor]",
        invalid:
          "redesign:data-[state=invalid]:[--context-chip-accent:var(--context-chip-invalid,var(--destructive-foreground))]",
      },
    },
    compoundVariants: [
      {
        kind: [
          "image",
          "video",
          "file",
          "mention",
          "terminal",
          "element",
          "preview-annotation",
          "review-comment",
          "pull-request",
          "pr-open",
          "pr-draft",
          "pr-merged",
          "pr-closed",
          "skill",
          "thread",
          "environment",
          "citation",
          "doc-pdf",
          "doc-word",
          "doc-spreadsheet",
          "doc-slides",
          "doc-epub",
        ],
        className:
          "[--context-chip-border:color-mix(in_oklab,var(--context-chip-accent)_34%,var(--contrast-border))] [--context-chip-border-hover:color-mix(in_oklab,var(--context-chip-accent)_48%,var(--contrast-border))] [--context-chip-foreground:color-mix(in_oklab,var(--context-chip-accent)_22%,var(--contrast-foreground))] border-(--context-chip-border) bg-(--context-chip-accent)/11 text-(--context-chip-foreground) [button:enabled&,a&]:hover:border-(--context-chip-border-hover) [button:enabled&,a&]:hover:bg-(--context-chip-accent)/17",
      },
      { state: "unresolved", className: "text-foreground" },
      { state: "invalid", className: "border-destructive/35 bg-destructive/8 text-destructive" },
    ],
  },
);

type ContextChipKind = NonNullable<VariantProps<typeof contextChipVariants>["kind"]>;

interface ContextChipProps extends useRender.ComponentProps<"span"> {
  kind?: ContextChipKind;
  state?: "unresolved" | "invalid";
  shape?: "inline" | "bubble";
}

function ContextChip({ className, kind, state, shape, render, ...props }: ContextChipProps) {
  const defaultProps = {
    className: cn(contextChipVariants({ kind, state, shape }), className),
    "data-slot": "context-chip",
    "data-state": state,
  };
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(defaultProps, props),
    render,
  });
}

function ContextChipLabel({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "block min-w-0 self-center truncate leading-tight redesign:self-baseline redesign:overflow-visible redesign:overflow-x-clip redesign:leading-[normal] redesign:underline redesign:decoration-transparent redesign:decoration-1 redesign:underline-offset-[0.2em] redesign:transition-colors redesign:motion-reduce:transition-none redesign:[:is(button:enabled,a):hover>&]:decoration-current",
        className,
      )}
      data-slot="context-chip-label"
      {...props}
    />
  );
}

function ContextChipAction({ className, render, ...props }: useRender.ComponentProps<"button">) {
  const defaultProps = {
    className: cn(
      "ml-[0.17em] inline-flex size-[1.17em] shrink-0 cursor-pointer items-center justify-center rounded-sm text-current transition-colors hover:bg-(--context-chip-accent,var(--color-foreground))/17 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none [&_svg]:size-[0.85em] redesign:size-[1em]",
      className,
    ),
    "data-slot": "context-chip-action",
    type: render ? undefined : ("button" as const),
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export { ContextChip, ContextChipAction, ContextChipLabel, type ContextChipKind };
