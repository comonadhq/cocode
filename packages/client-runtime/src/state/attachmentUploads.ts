import type { EnvironmentId } from "@cocode/contracts";

interface Transfer<Request, Result> {
  readonly request: Request;
  readonly environmentId: EnvironmentId;
  readonly controller: AbortController;
  readonly completion: PromiseWithResolvers<Result>;
  readonly progressListeners: Set<(progress: number) => void>;
  holders: number;
  started: boolean;
  retained: boolean;
  completed: { readonly result: Result } | undefined;
}

export interface AttachmentUploadLease<Result> {
  readonly result: Promise<Result>;
  readonly retain: () => void;
  readonly release: () => Promise<void>;
}

export function createAttachmentUploadRegistry<Request, Result>(options: {
  readonly environmentId: (request: Request) => EnvironmentId;
  readonly identity: (request: Request) => string;
  readonly concurrencyPerEnvironment: number;
  readonly transfer: (
    request: Request,
    signal: AbortSignal,
    reportProgress: (progress: number) => void,
  ) => Promise<Result>;
  readonly releaseUnused?: (request: Request, result: Result) => void | Promise<void>;
}) {
  const transfers = new Map<string, Transfer<Request, Result>>();
  const active = new Map<EnvironmentId, number>();

  const releaseUnused = async (entry: Transfer<Request, Result>) => {
    if (entry.retained || entry.completed === undefined) return;
    const { result } = entry.completed;
    entry.completed = undefined;
    await options.releaseUnused?.(entry.request, result);
  };

  function pump(environmentId: EnvironmentId) {
    for (const entry of transfers.values()) {
      const running = active.get(environmentId) ?? 0;
      if (running >= options.concurrencyPerEnvironment) return;
      if (entry.environmentId !== environmentId || entry.started) continue;
      entry.started = true;
      active.set(environmentId, running + 1);

      void (async () => {
        try {
          const result = await options.transfer(
            entry.request,
            entry.controller.signal,
            (progress) => {
              if (entry.controller.signal.aborted) return;
              for (const listener of entry.progressListeners) listener(progress);
            },
          );
          entry.completed = { result };
          if (entry.holders === 0) {
            await releaseUnused(entry);
            entry.completion.reject(new Error("Upload cancelled."));
          } else {
            entry.completion.resolve(result);
          }
        } catch (cause) {
          entry.completion.reject(cause);
        } finally {
          const remaining = (active.get(environmentId) ?? 1) - 1;
          if (remaining === 0) active.delete(environmentId);
          else active.set(environmentId, remaining);
          pump(environmentId);
        }
      })();
    }
  }

  return {
    hold(
      request: Request,
      reportProgress?: (progress: number) => void,
    ): AttachmentUploadLease<Result> {
      const environmentId = options.environmentId(request);
      const key = JSON.stringify([environmentId, options.identity(request)]);
      let current = transfers.get(key);
      if (current === undefined) {
        current = {
          request,
          environmentId,
          controller: new AbortController(),
          completion: Promise.withResolvers<Result>(),
          progressListeners: new Set(),
          holders: 0,
          started: false,
          retained: false,
          completed: undefined,
        };
        transfers.set(key, current);
        void current.completion.promise.catch(() => undefined);
      }
      const entry = current;
      entry.holders += 1;
      const listener =
        reportProgress === undefined ? undefined : (progress: number) => reportProgress(progress);
      if (listener !== undefined) entry.progressListeners.add(listener);
      let releasePromise: Promise<void> | undefined;
      pump(environmentId);

      return {
        result: entry.completion.promise,
        retain: () => {
          if (releasePromise === undefined) entry.retained = true;
        },
        release: () => {
          if (releasePromise !== undefined) return releasePromise;
          if (listener !== undefined) entry.progressListeners.delete(listener);
          entry.holders -= 1;
          if (entry.holders !== 0) {
            releasePromise = Promise.resolve();
            return releasePromise;
          }
          transfers.delete(key);
          if (!entry.started) entry.completion.reject(new Error("Upload cancelled."));
          entry.controller.abort();
          releasePromise = entry.completion.promise
            .catch(() => undefined)
            .then(() => releaseUnused(entry));
          return releasePromise;
        },
      };
    },
  };
}
