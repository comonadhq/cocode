import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { FilesystemBrowseEntry } from "@cocode/contracts/filesystem";
import { mSource, msg, type M } from "gt-react-native";

export const FOLDER_BROWSE_DEBOUNCE_MS = 250;

const MAX_SUGGESTIONS = 8;

export interface FolderBrowseTarget {
  readonly environmentId: EnvironmentId;
  readonly input: string;
  readonly openSessionId: number;
}

export interface FolderBrowseSnapshot {
  readonly entries: ReadonlyArray<FilesystemBrowseEntry>;
  readonly error: string | null;
  readonly loading: boolean;
  readonly activeTarget: FolderBrowseTarget | null;
}

export type FolderBrowseResult =
  | { readonly ok: true; readonly entries: ReadonlyArray<FilesystemBrowseEntry> }
  | { readonly ok: false; readonly error: string };

export type FolderBrowseFetcher = (request: {
  readonly environmentId: EnvironmentId;
  readonly partialPath: string;
  readonly signal: AbortSignal;
}) => Promise<FolderBrowseResult>;

const IDLE_SNAPSHOT: FolderBrowseSnapshot = {
  entries: [],
  error: null,
  loading: false,
  activeTarget: null,
};

const normalizeBrowseInput = (raw: string): string => (raw.trim() === "" ? "~/" : raw.trim());

const sameTarget = (left: FolderBrowseTarget | null, right: FolderBrowseTarget | null): boolean =>
  left !== null &&
  right !== null &&
  left.environmentId === right.environmentId &&
  left.input === right.input &&
  left.openSessionId === right.openSessionId;

export function createFolderBrowseController(
  fetchBrowse: FolderBrowseFetcher,
  debounceMs: number = FOLDER_BROWSE_DEBOUNCE_MS,
  resolve: M = mSource,
) {
  let openSessionId = 0;
  let isOpen = false;
  let currentTarget: FolderBrowseTarget | null = null;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightAbort: AbortController | null = null;
  let requestSeq = 0;
  let snapshot: FolderBrowseSnapshot = IDLE_SNAPSHOT;
  const listeners = new Set<() => void>();

  const emit = (next: FolderBrowseSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const cancelPending = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    if (inFlightAbort !== null) {
      inFlightAbort.abort();
      inFlightAbort = null;
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(): number {
      cancelPending();
      openSessionId += 1;
      isOpen = true;
      currentTarget = null;
      emit(IDLE_SNAPSHOT);
      return openSessionId;
    },
    dismiss() {
      cancelPending();
      isOpen = false;
      openSessionId += 1;
      currentTarget = null;
      emit(IDLE_SNAPSHOT);
    },
    update(environmentId: EnvironmentId | null, rawInput: string) {
      if (!isOpen || environmentId === null) {
        cancelPending();
        currentTarget = null;
        emit(IDLE_SNAPSHOT);
        return;
      }
      const input = normalizeBrowseInput(rawInput);
      const nextTarget: FolderBrowseTarget = { environmentId, input, openSessionId };
      if (sameTarget(currentTarget, nextTarget)) return;

      const environmentChanged =
        currentTarget !== null && currentTarget.environmentId !== environmentId;
      cancelPending();
      currentTarget = nextTarget;
      emit({
        entries: environmentChanged ? [] : snapshot.entries,
        error: null,
        loading: true,
        activeTarget: nextTarget,
      });

      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        if (!isOpen || !sameTarget(currentTarget, nextTarget)) return;
        const abortController = new AbortController();
        inFlightAbort = abortController;
        const seq = ++requestSeq;
        void fetchBrowse({
          environmentId: nextTarget.environmentId,
          partialPath: nextTarget.input,
          signal: abortController.signal,
        }).then(
          (result) => {
            if (inFlightAbort === abortController) inFlightAbort = null;
            if (!isOpen || seq !== requestSeq || !sameTarget(currentTarget, nextTarget)) return;
            emit(
              result.ok
                ? {
                    entries: result.entries.slice(0, MAX_SUGGESTIONS),
                    error: null,
                    loading: false,
                    activeTarget: nextTarget,
                  }
                : {
                    entries: [],
                    error: result.error,
                    loading: false,
                    activeTarget: nextTarget,
                  },
            );
          },
          (error: unknown) => {
            if (inFlightAbort === abortController) inFlightAbort = null;
            if (!isOpen || seq !== requestSeq || !sameTarget(currentTarget, nextTarget)) return;
            emit({
              entries: [],
              error:
                error instanceof Error ? error.message : resolve(msg("Could not browse folders.")),
              loading: false,
              activeTarget: nextTarget,
            });
          },
        );
      }, debounceMs);
    },
  };
}

export type FolderBrowseController = ReturnType<typeof createFolderBrowseController>;
