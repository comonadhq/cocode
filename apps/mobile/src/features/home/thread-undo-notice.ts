import * as ThreadUndo from "@cocode/client-runtime/state/thread-undo";
import { useSyncExternalStore } from "react";

export type UndoNotice = {
  readonly count?: number;
  readonly action: "Settled" | "Snoozed" | "Unpinned" | "Archived";
  readonly description?: string;
  readonly followUp?: { readonly label: string; readonly onPress: () => void };
  readonly claim: ReturnType<typeof ThreadUndo.begin>;
  readonly undo: () => Promise<void>;
};

let notice: UndoNotice | null = null;
let started = 0;
let published = 0;

let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function nextUndoSequence() {
  return ++started;
}

function notify() {
  for (const listener of listeners) listener();
}

export function readThreadUndoNotice() {
  return notice;
}

export function dismissThreadUndoNotice() {
  const previous = notice;
  notice = null;
  clearTimeout(expiry);
  previous?.claim.finish();
  notify();
}

ThreadUndo.subscribe(() => {
  if (notice !== null && !notice.claim.isCurrent()) dismissThreadUndoNotice();
});

export function showThreadUndoNotice(options: UndoNotice, sequence: number) {
  if (!options.claim.isCurrent() || sequence < published) {
    options.claim.finish();
    return;
  }
  published = sequence;
  dismissThreadUndoNotice();
  notice = {
    ...options,
    undo: async () => {
      if (notice?.claim !== options.claim || !options.claim.isCurrent()) return;
      dismissThreadUndoNotice();
      await options.undo();
    },
  };
  notify();
  expiry = setTimeout(dismissThreadUndoNotice, 5_000);
}

export function useThreadUndoNotice() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, readThreadUndoNotice);
}

export function showSelectionUndo(entries: ReadonlyArray<UndoNotice>, sequence: number) {
  const current = entries.filter((entry) => entry.claim.isCurrent());
  const first = current[0];
  if (!first) return;
  let active = current;
  showThreadUndoNotice(
    {
      ...first,
      count: current.length,
      claim: {
        isCurrent: () => current.some((entry) => entry.claim.isCurrent()),
        finish: () => {
          active = current.filter((entry) => entry.claim.isCurrent());
          for (const entry of current) entry.claim.finish();
        },
      },
      undo: async () => {
        await Promise.all(active.map((entry) => entry.undo()));
      },
    },
    sequence,
  );
}
