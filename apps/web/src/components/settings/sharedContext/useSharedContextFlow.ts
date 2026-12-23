import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextFlow,
  type ManagedRelaySession,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  AccountOverview,
  ControlReceipt,
  DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { sharedContextAccount, sharedContextLocal } from "../../../cloud/sharedContextState";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useAtomCommand } from "../../../state/use-atom-command";
import { toastManager } from "../../ui/toast";
import { type Origin, returnFocus } from "./SharedContextFlowDialog";

function bindingStampFor(overview: AccountOverview, environmentId: EnvironmentId): string {
  const binding = overview.environments.find((item) => item.environmentId === environmentId);
  if (binding === undefined) return `${overview.accountId}:unlinked`;
  return binding.bindingId === undefined
    ? `${overview.accountId}:${binding.state}`
    : `${overview.accountId}:${binding.state}:${binding.bindingId}`;
}

function storedSyncTimeFor(
  overview: AccountOverview,
  environmentId: EnvironmentId,
  overviewLoadedAt: DateTime.Utc,
): SharedContextAccountCache.StoredSyncTime | null {
  const binding = overview.environments.find((item) => item.environmentId === environmentId);
  if (
    binding === undefined ||
    binding.state !== "bound" ||
    binding.sync === undefined ||
    overview.readAt === undefined
  ) {
    return null;
  }
  const receivedAt = DateTime.make(binding.sync.receivedAt);
  const asOf = DateTime.make(overview.readAt);
  if (Option.isNone(receivedAt) || Option.isNone(asOf)) return null;
  return { receivedAt: receivedAt.value, asOf: asOf.value, overviewLoadedAt };
}

export interface ProjectedCachedChecks {
  readonly statuses: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
  readonly failed: ReadonlyMap<EnvironmentId, string>;
  readonly checkedAt: ReadonlyMap<EnvironmentId, DateTime.Utc>;
}

const EMPTY_CONTESTED: SharedContextAccount.ContestedRecords = { kind: "loaded", records: [] };

export function overviewFlowData(
  overview: AccountOverview,
): SharedContextAccount.SharedContextAccountData {
  return {
    overview,
    records: [],
    nextRecords: null,
    contestedRecords: EMPTY_CONTESTED,
    importGrants: [],
    nextImportGrants: null,
  };
}

const CHECK_KINDS: ReadonlyArray<SharedContextAccountCache.CheckKey["kind"]> = [
  "environment",
  "models",
];

export function latestCachedCheckForEnvironment(
  overview: AccountOverview,
  partition: SharedContextAccountCache.CachePartition,
  cached: ReadonlyMap<string, SharedContextAccountCache.CachedCheck>,
  environmentId: EnvironmentId,
): SharedContextAccountCache.CachedCheck | null {
  if (cached.size === 0) return null;
  const stamp = bindingStampFor(overview, environmentId);
  let winner: SharedContextAccountCache.CachedCheck | null = null;
  for (const kind of CHECK_KINDS) {
    const key: SharedContextAccountCache.CheckKey = {
      kind,
      environmentId,
      bindingStamp: stamp,
    };
    const entry = cached.get(SharedContextAccountCache.checkKey(key));
    if (
      entry === undefined ||
      !SharedContextAccountCache.samePartition(entry.partition, partition) ||
      !SharedContextAccountCache.sameCheckKey(entry.key, key)
    ) {
      continue;
    }
    if (winner === null || DateTime.isGreaterThan(entry.readAt, winner.readAt)) {
      winner = entry;
    }
  }
  return winner;
}

export function projectCachedChecks(
  overview: AccountOverview,
  partition: SharedContextAccountCache.CachePartition,
  cached: ReadonlyMap<string, SharedContextAccountCache.CachedCheck>,
): ProjectedCachedChecks {
  const statuses = new Map<EnvironmentId, SharedContextStatusResult>();
  const failed = new Map<EnvironmentId, string>();
  const checkedAt = new Map<EnvironmentId, DateTime.Utc>();

  if (cached.size === 0) return { statuses, failed, checkedAt };

  for (const binding of overview.environments) {
    const environmentId = binding.environmentId;
    const winner = latestCachedCheckForEnvironment(overview, partition, cached, environmentId);
    if (winner === null) continue;
    if (winner.outcome.kind === "ok") {
      statuses.set(environmentId, winner.outcome.status);
      checkedAt.set(environmentId, winner.readAt);
    } else {
      failed.set(environmentId, winner.outcome.message);
    }
  }

  return { statuses, failed, checkedAt };
}

interface PendingRefocus {
  readonly rowKey: string | null;
  readonly waitForCheck: boolean;
}

interface QueuedRowAct {
  readonly intent: SharedContextFlow.Intent;
  readonly opener: HTMLElement | null;
  readonly data: SharedContextFlow.FlowData;
  readonly rowKey: string;
}

export interface SharedContextFlowOptions {
  readonly onReceipt?: (command: DirectAccountControlCommand, receipt: ControlReceipt) => void;
}

export function useSharedContextFlow(
  session: ManagedRelaySession,
  options?: SharedContextFlowOptions,
) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const onReceipt = useStableCallback(
    (command: DirectAccountControlCommand, receipt: ControlReceipt) => {
      options?.onReceipt?.(command, receipt);
    },
  );
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const enqueue = useAtomCommand(sharedContextLocal.enqueue, { reportFailure: false });

  const busy = useAtomValue(sharedContextAccount.busyAtom);
  const checks = useAtomValue(sharedContextAccount.checksAtom);

  const origin = useRef<Origin | null>(null);
  const originRowKey = useRef<string | null>(null);
  const pendingRefocus = useRef<PendingRefocus | null>(null);

  const checkingRef = useRef<Set<EnvironmentId>>(new Set());
  const checkSeqRef = useRef(0);
  const modelsCheckCountRef = useRef(0);
  const queuedActsRef = useRef<Array<QueuedRowAct>>([]);
  const [queuedRowKeys, setQueuedRowKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [checking, setChecking] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const [checkingModels, setCheckingModels] = useState(false);

  const effectiveBusy: SharedContextAccountCache.BusyState =
    queuedRowKeys.size === 0
      ? busy
      : {
          inFlight: busy.inFlight,
          reloading: new Set([...busy.reloading, ...queuedRowKeys]),
        };

  const [flowController] = useState(() => {
    let activeControlScope: SharedContextAccountCache.BusyScope | null = null;
    let didMutate = false;
    const created = SharedContextFlow.createFlow({
      isCurrent: () => {
        const current = registry.get(sharedContextAccount.accountAtom);
        return current.kind !== "signed-out" && current.session === session;
      },
      now: DateTime.nowUnsafe,
      control: (command, options) => {
        const scope = activeControlScope;
        return control({
          session,
          command,
          ...(options?.reviewedPreviewDigest === undefined
            ? {}
            : { reviewedPreviewDigest: options.reviewedPreviewDigest }),
          ...(scope === null ? {} : { busyScope: scope }),
        }).then((result) => {
          if (result._tag === "Success") {
            if (SharedContextAccountCache.invalidatedBy(result.value).size > 0) {
              didMutate = true;
            }
            onReceipt(command, result.value);
          }
          return result;
        });
      },
      query: (request) => query({ session, query: request }),
      status: (environmentId, input) => status({ environmentId, input }),
      removeHeld: (environmentId, accountId) =>
        removeHeld({ environmentId, input: { accountId } }).then((result) => {
          if (result._tag === "Success") {
            sharedContextAccount.clearChecks(registry, { environmentId });
          }
          return result;
        }),
      enqueue: (environmentId, input) => enqueue({ environmentId, input }),
    });
    return {
      flow: created,
      beginScope: (scope: SharedContextAccountCache.BusyScope) => {
        activeControlScope = scope;
        didMutate = false;
      },
      finishScope: () => {
        const mutated = didMutate;
        activeControlScope = null;
        didMutate = false;
        return mutated;
      },
    };
  });
  const { flow } = flowController;

  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Returns focus to the opener after the initiating row lock or check finishes and DOM disabled clears.
  useEffect(() => {
    const pending = pendingRefocus.current;
    if (pending === null || state.step !== null || state.pending) return;
    if (pending.waitForCheck && (checking.size > 0 || checkingModels)) return;
    const stillLocked =
      pending.rowKey !== null
        ? SharedContextAccountCache.flowControlLocked("initiating-row", busy, pending.rowKey)
        : busy.inFlight !== null;
    if (stillLocked) return;
    pendingRefocus.current = null;
    if (document.activeElement === null || document.activeElement === document.body) {
      returnFocus(origin.current);
    }
  }, [busy, state.pending, state.step, checking, checkingModels]);

  const remember = (opener: HTMLElement | null, rowKey: string | null = null) => {
    origin.current = { opener, section: opener?.closest("section") ?? null };
    originRowKey.current = rowKey;
  };

  const settle = (rowKey: string | null) => {
    const next = flow.getSnapshot();
    if (next.step !== null) return;
    if (next.notice !== null) {
      toastManager.add({ type: next.notice.tone, title: next.notice.text });
    }
    pendingRefocus.current = { rowKey, waitForCheck: false };
  };

  const drainQueuedAct = () => {
    if (queuedActsRef.current.length === 0) return;
    const currentAccount = registry.get(sharedContextAccount.accountAtom);
    if (
      currentAccount.kind === "signed-out" ||
      currentAccount.session !== session ||
      flow.getSnapshot().step !== null
    ) {
      queuedActsRef.current = [];
      setQueuedRowKeys(new Set());
      return;
    }
    if (
      flow.getSnapshot().pending ||
      registry.get(sharedContextAccount.busyAtom).inFlight !== null
    ) {
      return;
    }
    const next = queuedActsRef.current.shift();
    if (next === undefined) return;
    setQueuedRowKeys(new Set(queuedActsRef.current.map((entry) => entry.rowKey)));
    remember(next.opener, next.rowKey);
    const scope: SharedContextAccountCache.BusyScope = { kind: "row", key: next.rowKey };
    void runWork(scope, scope, () => flow.run(next.intent, next.data));
  };

  const runWork = async (
    scope: SharedContextAccountCache.BusyScope,
    controlScope: SharedContextAccountCache.BusyScope,
    work: () => Promise<unknown>,
  ) => {
    if (flow.getSnapshot().pending) return;
    const token = sharedContextAccount.beginBusy(registry, scope);
    if (token === null) return;
    flowController.beginScope(controlScope);
    const finish = () => {
      const keepReloading = flowController.finishScope();
      settle(controlScope.kind === "row" ? controlScope.key : null);
      sharedContextAccount.endBusy(registry, token, { keepReloading });
    };
    await work().finally(finish);
    drainQueuedAct();
  };

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Drains queued actions when an externally owned flow releases the shared account busy lock.
  useEffect(() => {
    if (queuedRowKeys.size === 0) return;
    let cancelled = false;
    const scheduleDrain = () => {
      queueMicrotask(() => {
        if (!cancelled) drainQueuedAct();
      });
    };
    if (registry.get(sharedContextAccount.busyAtom).inFlight === null) {
      scheduleDrain();
    }
    const unsubscribe = registry.subscribe(sharedContextAccount.busyAtom, (nextBusy) => {
      if (nextBusy.inFlight === null) scheduleDrain();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [drainQueuedAct, queuedRowKeys.size, registry]);

  const run = async (intent: SharedContextFlow.Intent, data: SharedContextFlow.FlowData) => {
    const scope: SharedContextAccountCache.BusyScope = { kind: "dialog" };
    const controlScope: SharedContextAccountCache.BusyScope =
      originRowKey.current !== null ? { kind: "row", key: originRowKey.current } : scope;
    await runWork(scope, controlScope, () => flow.run(intent, data));
  };

  const act = (
    intent: SharedContextFlow.Intent,
    opener: HTMLElement | null,
    data: SharedContextFlow.FlowData,
    rowKey: string,
  ) => {
    if (flow.getSnapshot().step !== null) return;
    const currentBusy = registry.get(sharedContextAccount.busyAtom);
    if (flow.getSnapshot().pending || currentBusy.inFlight !== null) {
      if (
        (currentBusy.inFlight?.kind === "row" && currentBusy.inFlight.key === rowKey) ||
        queuedActsRef.current.some((entry) => entry.rowKey === rowKey)
      ) {
        return;
      }
      queuedActsRef.current.push({ intent, opener, data, rowKey });
      setQueuedRowKeys(new Set(queuedActsRef.current.map((entry) => entry.rowKey)));
      return;
    }
    remember(opener, rowKey);
    const scope: SharedContextAccountCache.BusyScope = { kind: "row", key: rowKey };
    void runWork(scope, scope, () => flow.run(intent, data));
  };

  const submit = (values: Readonly<Record<string, string>>) => {
    const scope: SharedContextAccountCache.BusyScope = { kind: "dialog" };
    const controlScope: SharedContextAccountCache.BusyScope =
      originRowKey.current !== null ? { kind: "row", key: originRowKey.current } : scope;
    return runWork(scope, controlScope, () => flow.submit(values));
  };

  const check = async (
    kind: SharedContextAccountCache.CheckKey["kind"],
    targets: ReadonlyArray<SharedContextFlow.CheckTarget>,
    opener: HTMLElement,
  ) => {
    remember(opener, null);
    const startAccount = registry.get(sharedContextAccount.accountAtom);
    if (startAccount.kind !== "ready" || startAccount.session !== session) return;
    const fresh = targets.filter((item) => !checkingRef.current.has(item.environmentId));
    if (fresh.length === 0) return;

    const startPartition = startAccount.partition;
    const captured = fresh.map((target) => ({
      target,
      bindingStamp: bindingStampFor(startAccount.overview, target.environmentId),
      requestSeq: (checkSeqRef.current += 1),
    }));

    for (const item of fresh) checkingRef.current.add(item.environmentId);
    setChecking(new Set(checkingRef.current));
    if (kind === "models") {
      modelsCheckCountRef.current += 1;
      setCheckingModels(true);
    }

    await Promise.all(
      captured.map(async ({ target, bindingStamp, requestSeq }) => {
        const result = await status({
          environmentId: target.environmentId,
          input: { projectId: target.projectId, accountId: target.accountId },
        }).catch(() => null);
        const liveAccount = registry.get(sharedContextAccount.accountAtom);
        if (liveAccount.kind !== "ready" || liveAccount.session !== session) return;
        const activeBindingStamp = bindingStampFor(liveAccount.overview, target.environmentId);
        const stored = storedSyncTimeFor(
          liveAccount.overview,
          target.environmentId,
          liveAccount.checkedAt,
        );
        const outcome: SharedContextAccountCache.CheckOutcome =
          result?._tag === "Success" && result.value.projectId === target.projectId
            ? { kind: "ok", status: result.value }
            : { kind: "failed", message: gt`Could not check ${{ name: target.name }}. Try again.` };
        sharedContextAccount.recordCheck(registry, {
          partition: startPartition,
          key: { kind, environmentId: target.environmentId, bindingStamp },
          activeBindingStamp,
          readAt: DateTime.nowUnsafe(),
          requestSeq,
          outcome,
          stored,
        });
      }),
    );

    for (const item of fresh) checkingRef.current.delete(item.environmentId);
    setChecking(new Set(checkingRef.current));
    if (kind === "models") {
      modelsCheckCountRef.current = Math.max(0, modelsCheckCountRef.current - 1);
      setCheckingModels(modelsCheckCountRef.current > 0);
    }
    pendingRefocus.current = { rowKey: null, waitForCheck: true };
  };

  return {
    flow,
    state,
    busy: effectiveBusy,
    checks,
    checking,
    checkingModels,
    origin,
    remember,
    run,
    act,
    submit,
    check,
  };
}
