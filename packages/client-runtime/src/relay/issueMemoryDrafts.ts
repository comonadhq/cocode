import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type {
  IssueMemoryDraft,
  IssueMemoryDraftResult,
  IssueMemorySourceCoverage,
} from "@cocode/contracts/issue";
import {
  type AccountOverview,
  type BatchControl,
  type BatchControlItem,
  type ControlOutcome,
  type ControlReceipt,
  type ControlRejection,
  type DirectAccountControlCommand,
  IdempotencyKey,
  type LinkGeneration,
  type SharedProject,
  type SharedProjectId,
  type SingleControlOutcome,
} from "@cocode/contracts/sharedContext";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-i18n";
import { ManagedRelaySharedContextError } from "./managedRelay.ts";
import { isBatchControlSupported } from "./sharedContextBatch.ts";

const isManagedRelaySharedContextError = Schema.is(ManagedRelaySharedContextError);

type CorrectMemoryCommand = Extract<BatchControlItem, { readonly _tag: "correct-memory" }>;
type CorrectMemoryScope = CorrectMemoryCommand["scope"];

export type IssueMemorySaveTarget =
  | { readonly _tag: "project"; readonly sharedProjectId: SharedProjectId }
  | { readonly _tag: "personal" };

export interface EditableIssueMemoryDraft {
  readonly id: string;
  readonly statement: string;
  readonly certainty: IssueMemoryDraft["certainty"];
  readonly selected: boolean;
  readonly edited: boolean;
  readonly lastError: string | null;
}

export interface IssueMemoryPendingBatch {
  readonly command: BatchControl;
  readonly sentIds: ReadonlyArray<string>;
}

export interface PendingSingleMemorySave {
  readonly command: CorrectMemoryCommand;
  readonly idempotencyKey: IdempotencyKey;
}

export interface IssueMemoryPendingSingle extends PendingSingleMemorySave {
  readonly itemId: string | null;
}

function pendingSingleMemorySaveKey(
  accountId: string | null,
  relayOrigin: string | null,
): string | null {
  if (accountId === null || relayOrigin === null) return null;
  return `${accountId}\u0000${relayOrigin}`;
}

export const pendingSingleMemorySavesAtom = Atom.make<ReadonlyMap<string, PendingSingleMemorySave>>(
  new Map(),
).pipe(Atom.keepAlive);

export function getPendingSingleMemorySave(
  pendingSingles: ReadonlyMap<string, PendingSingleMemorySave>,
  accountId: string | null,
  relayOrigin: string | null,
): PendingSingleMemorySave | null {
  const key = pendingSingleMemorySaveKey(accountId, relayOrigin);
  if (key === null) return null;
  return pendingSingles.get(key) ?? null;
}

export function setPendingSingleMemorySave(
  registry: AtomRegistry.AtomRegistry,
  accountId: string | null,
  relayOrigin: string | null,
  pending: PendingSingleMemorySave | null,
): void {
  const key = pendingSingleMemorySaveKey(accountId, relayOrigin);
  if (key === null) return;
  registry.update(pendingSingleMemorySavesAtom, (current) => {
    const existing = current.get(key) ?? null;
    if (existing === pending) return current;
    const next = new Map(current);
    if (pending === null) {
      next.delete(key);
    } else {
      next.set(key, pending);
    }
    return next;
  });
}

interface PendingBatchStatus {
  readonly command: BatchControl;
  readonly idempotencyKey?: IdempotencyKey;
  readonly ambiguous: boolean;
  readonly unresolvedDowngrade: boolean;
}

export interface IssueProjectLinkSnapshot {
  readonly linkedSharedProjectId: SharedProjectId | null;
  readonly expectedGeneration: LinkGeneration | null;
  readonly canLinkProject: boolean;
  readonly linkKey: string;
  readonly sharedProjects: ReadonlyArray<SharedProject>;
  readonly batchControlSupported: boolean;
  readonly hasUnresolvedBatch?: boolean | undefined;
  readonly pendingMemoryBatches?: ReadonlyArray<PendingBatchStatus> | undefined;
  readonly pendingSingle?: PendingSingleMemorySave | null | undefined;
}

export type IssueMemoryDraftPhase = "closed" | "loading" | "ready" | "unavailable" | "error";

export interface IssueMemoryDraftSessionState {
  readonly phase: IssueMemoryDraftPhase;
  readonly issueKey: string;
  readonly accountId: string | null;
  readonly requestToken: number;
  readonly includeInternalNotes: boolean;
  readonly items: ReadonlyArray<EditableIssueMemoryDraft>;
  readonly coverage: IssueMemorySourceCoverage | null;
  readonly unavailableReason: "no-text-generation-model" | "generation-failed" | null;
  readonly errorMessage: string | null;
  readonly target: IssueMemorySaveTarget;
  readonly linkProject: boolean;
  readonly initialLinkKey: string | null;
  readonly pendingLinkKey: string | null;
  readonly relinkPending: boolean;
  readonly legacyRelay: boolean;
  readonly unresolvedBatch: boolean;
  readonly pendingBatch: IssueMemoryPendingBatch | null;
  readonly pendingSingle: IssueMemoryPendingSingle | null;
  readonly saving: boolean;
  readonly savedCount: number;
}

export type IssueMemoryControlSendResult =
  | { readonly _tag: "receipt"; readonly receipt: ControlReceipt }
  | {
      readonly _tag: "error";
      readonly message: string;
      readonly batchUnsupported?: boolean;
      readonly batchUnresolved?: boolean;
    };

function unresolvedMemoryBatches(
  pendingBatches: ReadonlyArray<PendingBatchStatus> | undefined,
): ReadonlyArray<PendingBatchStatus> {
  if (pendingBatches === undefined) return [];
  return pendingBatches.filter(
    (entry) =>
      (entry.ambiguous || entry.unresolvedDowngrade) &&
      entry.command.items.some((item) => item._tag === "correct-memory"),
  );
}

function hasUnresolvedMemoryBatch(
  pendingBatches: ReadonlyArray<PendingBatchStatus> | undefined,
): boolean {
  return unresolvedMemoryBatches(pendingBatches).length > 0;
}

export function resolveIssueProjectLinkSnapshot(
  overview: AccountOverview | null,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  pendingBatches?: ReadonlyArray<PendingBatchStatus>,
  pendingSingle?: PendingSingleMemorySave | null,
): IssueProjectLinkSnapshot {
  const memoryBatches =
    pendingBatches === undefined ? undefined : unresolvedMemoryBatches(pendingBatches);
  const hasUnresolvedBatch = memoryBatches === undefined ? undefined : memoryBatches.length > 0;
  const singleField = pendingSingle === undefined ? {} : { pendingSingle };
  if (overview === null) {
    return {
      linkedSharedProjectId: null,
      expectedGeneration: null,
      canLinkProject: false,
      linkKey: "none",
      sharedProjects: [],
      batchControlSupported: false,
      ...(hasUnresolvedBatch === undefined
        ? {}
        : { hasUnresolvedBatch, pendingMemoryBatches: memoryBatches }),
      ...singleField,
    };
  }
  const activeLink = overview.links.find(
    (link) =>
      link.state === "active" &&
      link.environmentId === environmentId &&
      link.localProjectId === projectId,
  );
  const existingLink =
    activeLink ??
    overview.links.find(
      (link) => link.environmentId === environmentId && link.localProjectId === projectId,
    );
  const environmentBound = overview.environments.some(
    (env) => env.environmentId === environmentId && env.state === "bound",
  );
  const linkedSharedProjectId = activeLink?.sharedProjectId ?? null;
  const expectedGeneration = existingLink?.generation ?? null;
  return {
    linkedSharedProjectId,
    expectedGeneration,
    canLinkProject: environmentBound && linkedSharedProjectId === null,
    linkKey: `${linkedSharedProjectId ?? "unlinked"}:${expectedGeneration ?? "none"}`,
    sharedProjects: overview.sharedProjects,
    batchControlSupported: isBatchControlSupported(overview),
    ...(hasUnresolvedBatch === undefined
      ? {}
      : { hasUnresolvedBatch, pendingMemoryBatches: memoryBatches }),
    ...singleField,
  };
}

function defaultSaveTarget(link: IssueProjectLinkSnapshot): IssueMemorySaveTarget {
  if (link.linkedSharedProjectId !== null) {
    return { _tag: "project", sharedProjectId: link.linkedSharedProjectId };
  }
  const firstProject = link.sharedProjects[0];
  if (firstProject !== undefined) {
    return { _tag: "project", sharedProjectId: firstProject.sharedProjectId };
  }
  return { _tag: "personal" };
}

export function createClosedDraftState(
  issueKey: string,
  accountId: string | null,
  requestToken = 0,
): IssueMemoryDraftSessionState {
  return {
    phase: "closed",
    issueKey,
    accountId,
    requestToken,
    includeInternalNotes: false,
    items: [],
    coverage: null,
    unavailableReason: null,
    errorMessage: null,
    target: { _tag: "personal" },
    linkProject: false,
    initialLinkKey: null,
    pendingLinkKey: null,
    relinkPending: false,
    legacyRelay: false,
    unresolvedBatch: false,
    pendingBatch: null,
    pendingSingle: null,
    saving: false,
    savedCount: 0,
  };
}

export function isDraftEditingLocked(state: IssueMemoryDraftSessionState): boolean {
  return (
    state.saving ||
    state.pendingBatch !== null ||
    state.pendingSingle !== null ||
    state.unresolvedBatch
  );
}

function syncPendingSingle(
  current: IssueMemoryPendingSingle | null,
  link: IssueProjectLinkSnapshot,
): IssueMemoryPendingSingle | null {
  if (link.pendingSingle === undefined) return current;
  if (link.pendingSingle === null) {
    return current?.itemId === null ? null : current;
  }
  if (current !== null) return current;
  return {
    command: link.pendingSingle.command,
    idempotencyKey: link.pendingSingle.idempotencyKey,
    itemId: null,
  };
}

export function syncDraftContext(
  state: IssueMemoryDraftSessionState,
  input: {
    readonly issueKey: string;
    readonly accountId: string | null;
    readonly link?: IssueProjectLinkSnapshot;
  },
): IssueMemoryDraftSessionState {
  if (state.issueKey !== input.issueKey || state.accountId !== input.accountId) {
    return createClosedDraftState(input.issueKey, input.accountId, state.requestToken + 1);
  }
  if (input.link === undefined || state.phase === "closed") {
    return state;
  }
  const nextPendingSingle = syncPendingSingle(state.pendingSingle, input.link);
  const nextUnresolvedBatch =
    state.pendingBatch !== null ||
    (input.link.hasUnresolvedBatch === undefined
      ? state.unresolvedBatch
      : input.link.hasUnresolvedBatch);
  const nextLegacy = nextUnresolvedBatch
    ? false
    : state.legacyRelay || !input.link.batchControlSupported;
  if (state.pendingLinkKey !== null && input.link.linkKey === state.pendingLinkKey) {
    return {
      ...state,
      legacyRelay: nextLegacy,
      unresolvedBatch: nextUnresolvedBatch,
      pendingSingle: nextPendingSingle,
      initialLinkKey: state.pendingLinkKey,
      pendingLinkKey: null,
      linkProject: false,
    };
  }
  const relinkChanged =
    state.initialLinkKey !== null && input.link.linkKey !== state.initialLinkKey;
  if (
    !relinkChanged &&
    nextLegacy === state.legacyRelay &&
    nextUnresolvedBatch === state.unresolvedBatch &&
    nextPendingSingle === state.pendingSingle
  ) {
    return state;
  }
  return {
    ...state,
    legacyRelay: nextLegacy,
    unresolvedBatch: nextUnresolvedBatch,
    pendingSingle: nextPendingSingle,
    pendingLinkKey: relinkChanged ? null : state.pendingLinkKey,
    relinkPending: relinkChanged ? true : state.relinkPending,
    linkProject: input.link.linkedSharedProjectId !== null ? false : state.linkProject,
  };
}

export function startDraftRequest(
  state: IssueMemoryDraftSessionState,
  input: {
    readonly issueKey: string;
    readonly accountId: string | null;
    readonly includeInternalNotes: boolean;
    readonly link: IssueProjectLinkSnapshot;
  },
): IssueMemoryDraftSessionState {
  const preserveTarget =
    state.issueKey === input.issueKey &&
    state.accountId === input.accountId &&
    state.phase !== "closed";
  if (preserveTarget && (state.pendingBatch !== null || state.pendingSingle !== null)) {
    return state;
  }
  const nextToken = state.requestToken + 1;
  const unresolvedBatch = input.link.hasUnresolvedBatch === true;
  const pendingSingle =
    input.link.pendingSingle != null
      ? {
          command: input.link.pendingSingle.command,
          idempotencyKey: input.link.pendingSingle.idempotencyKey,
          itemId: null,
        }
      : null;
  return {
    phase: "loading",
    issueKey: input.issueKey,
    accountId: input.accountId,
    requestToken: nextToken,
    includeInternalNotes: input.includeInternalNotes,
    items: [],
    coverage: null,
    unavailableReason: null,
    errorMessage: null,
    target: preserveTarget ? state.target : defaultSaveTarget(input.link),
    linkProject: preserveTarget && input.link.canLinkProject ? state.linkProject : false,
    initialLinkKey: input.link.linkKey,
    pendingLinkKey: null,
    relinkPending: false,
    legacyRelay: !input.link.batchControlSupported && !unresolvedBatch,
    unresolvedBatch,
    pendingBatch: null,
    pendingSingle,
    saving: false,
    savedCount: 0,
  };
}

export function receiveDraftResult(
  state: IssueMemoryDraftSessionState,
  input: {
    readonly requestToken: number;
    readonly issueKey: string;
    readonly accountId: string | null;
    readonly result: IssueMemoryDraftResult;
    readonly link: IssueProjectLinkSnapshot;
  },
): IssueMemoryDraftSessionState {
  if (
    state.requestToken !== input.requestToken ||
    state.issueKey !== input.issueKey ||
    state.accountId !== input.accountId ||
    state.phase !== "loading"
  ) {
    return state;
  }
  const pendingSingle = syncPendingSingle(state.pendingSingle, input.link);
  const unresolvedBatch =
    input.link.hasUnresolvedBatch === undefined
      ? state.unresolvedBatch
      : input.link.hasUnresolvedBatch;
  const legacyRelay = unresolvedBatch
    ? false
    : state.legacyRelay || !input.link.batchControlSupported;
  switch (input.result._tag) {
    case "unavailable":
      return {
        ...state,
        phase: "unavailable",
        unavailableReason: input.result.reason,
        errorMessage: null,
        items: [],
        coverage: null,
        legacyRelay,
        unresolvedBatch,
        pendingSingle,
      };
    case "drafts": {
      const relinkChanged =
        state.initialLinkKey !== null && input.link.linkKey !== state.initialLinkKey;
      return {
        ...state,
        phase: "ready",
        unavailableReason: null,
        errorMessage: null,
        coverage: input.result.coverage,
        items: input.result.drafts.map((draft, index) => ({
          id: `draft-${input.requestToken}-${index}`,
          statement: draft.statement,
          certainty: draft.certainty,
          selected: true,
          edited: false,
          lastError: null,
        })),
        relinkPending: relinkChanged,
        legacyRelay,
        unresolvedBatch,
        pendingSingle,
      };
    }
    default: {
      const unhandled: never = input.result;
      return unhandled;
    }
  }
}

export function receiveDraftError(
  state: IssueMemoryDraftSessionState,
  input: {
    readonly requestToken: number;
    readonly issueKey: string;
    readonly accountId: string | null;
    readonly message: string;
  },
): IssueMemoryDraftSessionState {
  if (
    state.requestToken !== input.requestToken ||
    state.issueKey !== input.issueKey ||
    state.accountId !== input.accountId ||
    state.phase !== "loading"
  ) {
    return state;
  }
  return {
    ...state,
    phase: "error",
    errorMessage: input.message,
    unavailableReason: null,
  };
}

export function toggleDraftSelected(
  state: IssueMemoryDraftSessionState,
  id: string,
): IssueMemoryDraftSessionState {
  if (isDraftEditingLocked(state)) return state;
  return {
    ...state,
    items: state.items.map((item) =>
      item.id === id ? { ...item, selected: !item.selected, lastError: null } : item,
    ),
  };
}

export function updateDraftStatement(
  state: IssueMemoryDraftSessionState,
  id: string,
  statement: string,
): IssueMemoryDraftSessionState {
  if (isDraftEditingLocked(state)) return state;
  return {
    ...state,
    items: state.items.map((item) =>
      item.id === id ? { ...item, statement, edited: true, lastError: null } : item,
    ),
  };
}

export function selectSaveTarget(
  state: IssueMemoryDraftSessionState,
  target: IssueMemorySaveTarget,
  link: IssueProjectLinkSnapshot,
): IssueMemoryDraftSessionState {
  if (isDraftEditingLocked(state)) return state;
  return {
    ...state,
    target,
    linkProject:
      target._tag === "project" && link.canLinkProject && state.pendingLinkKey === null
        ? state.linkProject
        : false,
    initialLinkKey: state.pendingLinkKey === null ? link.linkKey : state.initialLinkKey,
    relinkPending: false,
    errorMessage: null,
  };
}

export function setLinkProjectOption(
  state: IssueMemoryDraftSessionState,
  enabled: boolean,
  link: IssueProjectLinkSnapshot,
): IssueMemoryDraftSessionState {
  if (isDraftEditingLocked(state)) return state;
  return {
    ...state,
    linkProject:
      enabled &&
      state.target._tag === "project" &&
      link.canLinkProject &&
      state.pendingLinkKey === null,
  };
}

export function confirmRelinkTarget(
  state: IssueMemoryDraftSessionState,
  link: IssueProjectLinkSnapshot,
): IssueMemoryDraftSessionState {
  if (state.saving || state.pendingBatch !== null || state.pendingSingle !== null) return state;
  return {
    ...state,
    target: defaultSaveTarget(link),
    linkProject: false,
    initialLinkKey: link.linkKey,
    pendingLinkKey: null,
    relinkPending: false,
    errorMessage: null,
  };
}

export function selectedValidDrafts(
  state: IssueMemoryDraftSessionState,
): ReadonlyArray<EditableIssueMemoryDraft> {
  return state.items.filter((item) => item.selected && item.statement.trim().length > 0);
}

export function canSaveDrafts(state: IssueMemoryDraftSessionState): boolean {
  if (state.phase !== "ready" || state.saving) return false;
  if (state.accountId === null) return false;
  if (state.pendingBatch !== null || state.pendingSingle !== null || state.unresolvedBatch) {
    return true;
  }
  if (state.relinkPending) return false;
  const selected = state.items.filter((item) => item.selected);
  if (selected.length === 0) return false;
  return selected.every((item) => item.statement.trim().length > 0);
}

function describeControlRejection(reason: ControlRejection): string {
  switch (reason) {
    case "not-found":
      return msg("Target shared project was not found.");
    case "not-enabled":
      return msg("Shared context is not turned on for this account.");
    case "capacity":
      return msg("Shared context archive is full. Free space or raise the limit before saving.");
    case "stale-preview":
      return msg("Preview expired before confirmation. Retry saving.");
    case "stale-revision":
      return msg("Shared context changed. Retry saving this memory.");
    case "proposal-superseded":
      return msg("This item was superseded.");
    case "link-conflict":
      return msg("Project link changed on another device. Confirm the target and retry.");
    case "unknown-environment":
      return msg("This environment is not linked to shared context.");
    case "unqualified-profile":
      return msg("Shared context is not active for this account.");
    case "invalid-schedule":
      return msg("Invalid schedule parameter.");
    case "root-not-granted":
      return msg("Folder access was not granted.");
    case "idempotency-conflict":
      return msg("A conflicting control used the same request key. Retry saving.");
    case "requires-reviewed-digest":
      return msg("This control requires an individual reviewed confirmation.");
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

function isAppliedSingleOutcome(outcome: SingleControlOutcome): boolean {
  switch (outcome._tag) {
    case "applied":
    case "replayed":
      return true;
    case "rejected":
    case "deletion-accepted":
    case "run-joined":
      return false;
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

function outcomeErrorMessage(outcome: SingleControlOutcome): string {
  switch (outcome._tag) {
    case "rejected":
      return describeControlRejection(outcome.reason);
    case "applied":
    case "replayed":
      return "";
    case "deletion-accepted":
    case "run-joined":
      return msg("Unexpected shared-context response. Retry saving.");
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

const LEGACY_BATCH_UNSUPPORTED_MESSAGE =
  "This relay does not support batch saves. Your edits were kept; save again to submit one by one.";
const UNRESOLVED_BATCH_MESSAGE =
  "A previous batch save could not be confirmed because this relay no longer supports batch saves. Reconcile that batch before saving memories individually.";
const UNRESOLVED_BATCH_RECONCILE_MESSAGE =
  "An earlier batch save still needs confirmation. Reconcile it in Shared Context settings before saving modified drafts.";

function memoryItemKey(scope: CorrectMemoryScope, statement: string): string {
  switch (scope._tag) {
    case "project":
      return `project\u0000${scope.sharedProjectId}\u0000${statement}`;
    case "work":
      return `work\u0000${scope.sharedProjectId}\u0000${scope.workScopeId}\u0000${statement}`;
    case "personal":
      return `personal\u0000${statement}`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

function applyExternalPendingBatchReceipts(
  state: IssueMemoryDraftSessionState,
  reconciled: ReadonlyArray<{
    readonly command: BatchControl;
    readonly outcome: ControlOutcome;
  }>,
  unresolvedRemaining: boolean,
  overrideError?: string,
): IssueMemoryDraftSessionState {
  const appliedCounts = new Map<string, number>();
  const failedErrors = new Map<string, string>();
  let failedItemsCount = 0;
  let topLevelError: string | null = null;

  for (const entry of reconciled) {
    switch (entry.outcome._tag) {
      case "batch": {
        if (entry.outcome.items.length !== entry.command.items.length) {
          topLevelError ??=
            "Shared context returned an unexpected batch receipt. Your edits were kept.";
          break;
        }
        for (let index = 0; index < entry.command.items.length; index += 1) {
          const cmdItem = entry.command.items[index];
          const itemOutcome = entry.outcome.items[index];
          if (cmdItem === undefined || itemOutcome === undefined) continue;
          if (cmdItem._tag !== "correct-memory") continue;
          const key = memoryItemKey(cmdItem.scope, cmdItem.statement.trim());
          if (isAppliedSingleOutcome(itemOutcome)) {
            appliedCounts.set(key, (appliedCounts.get(key) ?? 0) + 1);
          } else {
            failedItemsCount += 1;
            failedErrors.set(key, outcomeErrorMessage(itemOutcome));
          }
        }
        break;
      }
      case "rejected":
        topLevelError ??= describeControlRejection(entry.outcome.reason);
        break;
      case "applied":
      case "replayed":
      case "deletion-accepted":
      case "run-joined":
        topLevelError ??=
          "Shared context returned an unexpected batch receipt. Your edits were kept.";
        break;
      default: {
        const unhandled: never = entry.outcome;
        return unhandled;
      }
    }
  }

  const scope = memoryScopeFor(state.target);
  const remaining: Array<EditableIssueMemoryDraft> = [];
  let matchedApplied = 0;
  for (const item of state.items) {
    const key = memoryItemKey(scope, item.statement.trim());
    const remainingApplied = appliedCounts.get(key) ?? 0;
    if (remainingApplied > 0) {
      appliedCounts.set(key, remainingApplied - 1);
      matchedApplied += 1;
      continue;
    }
    const itemError = failedErrors.get(key);
    remaining.push(itemError === undefined ? item : { ...item, lastError: itemError });
  }

  const errorMessage =
    overrideError ??
    topLevelError ??
    (failedItemsCount > 0
      ? matchedApplied > 0
        ? `Saved ${matchedApplied} memories from the earlier batch. ${failedItemsCount} failed and kept your edits.`
        : `Could not save ${failedItemsCount} memories from the earlier batch. Your edits were kept.`
      : null);

  return {
    ...state,
    saving: false,
    legacyRelay: false,
    unresolvedBatch: unresolvedRemaining,
    pendingBatch: null,
    items: remaining,
    savedCount: state.savedCount + matchedApplied,
    errorMessage,
  };
}

function isUnresolvedBatchDowngradeCause(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("Batch control outcome is unresolved");
}

function applyBatchSaveReceipt(
  state: IssueMemoryDraftSessionState,
  sentIds: ReadonlyArray<string>,
  outcome: ControlOutcome,
): IssueMemoryDraftSessionState {
  switch (outcome._tag) {
    case "rejected":
      if (outcome.reason === "not-enabled") {
        return {
          ...state,
          saving: false,
          legacyRelay: true,
          errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
        };
      }
      return {
        ...state,
        saving: false,
        errorMessage: describeControlRejection(outcome.reason),
      };
    case "applied":
    case "replayed":
    case "deletion-accepted":
    case "run-joined":
      return {
        ...state,
        saving: false,
        errorMessage: msg(
          "Shared context returned an unexpected batch receipt. Your edits were kept.",
        ),
      };
    case "batch": {
      if (outcome.items.length !== sentIds.length) {
        return {
          ...state,
          saving: false,
          errorMessage: msg(
            "Shared context returned an unexpected batch receipt. Your edits were kept.",
          ),
        };
      }
      const appliedIds = new Set<string>();
      const errorsById = new Map<string, string>();
      for (let index = 0; index < sentIds.length; index += 1) {
        const id = sentIds[index];
        const itemOutcome = outcome.items[index];
        if (id === undefined || itemOutcome === undefined) continue;
        if (isAppliedSingleOutcome(itemOutcome)) {
          appliedIds.add(id);
        } else {
          errorsById.set(id, outcomeErrorMessage(itemOutcome));
        }
      }
      const remaining = state.items
        .filter((item) => !appliedIds.has(item.id))
        .map((item) => {
          const itemError = errorsById.get(item.id);
          return itemError === undefined ? item : { ...item, lastError: itemError };
        });
      const savedCount = state.savedCount + appliedIds.size;
      const failedCount = errorsById.size;
      return {
        ...state,
        saving: false,
        items: remaining,
        savedCount,
        errorMessage:
          failedCount > 0
            ? appliedIds.size > 0
              ? mSource(
                  msg`Saved ${{ saved: appliedIds.size }} memories. ${{ failed: failedCount }} failed and kept your edits.`,
                )
              : mSource(
                  msg`Could not save ${{ failed: failedCount }} selected memories. Your edits were kept.`,
                )
            : null,
      };
    }
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

function memoryScopeFor(target: IssueMemorySaveTarget): CorrectMemoryScope {
  switch (target._tag) {
    case "project":
      return { _tag: "project", sharedProjectId: target.sharedProjectId };
    case "personal":
      return { _tag: "personal" };
    default: {
      const unhandled: never = target;
      return unhandled;
    }
  }
}

function buildBatchSaveCommand(
  items: ReadonlyArray<EditableIssueMemoryDraft>,
  target: IssueMemorySaveTarget,
): BatchControl {
  const scope = memoryScopeFor(target);
  const batchItems: Array<BatchControlItem> = items.map((item) => ({
    _tag: "correct-memory",
    scope,
    statement: item.statement.trim(),
    supersedes: null,
  }));
  return { _tag: "batch-control", items: batchItems };
}

function defaultIdempotencyKey(): IdempotencyKey {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return IdempotencyKey.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  );
}

export async function executeDraftSave(input: {
  readonly state: IssueMemoryDraftSessionState;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly link: IssueProjectLinkSnapshot;
  readonly createIdempotencyKey?: () => IdempotencyKey;
  readonly sendControl: (
    command: DirectAccountControlCommand,
    options?: { readonly idempotencyKey?: IdempotencyKey },
  ) => Promise<IssueMemoryControlSendResult>;
}): Promise<IssueMemoryDraftSessionState> {
  let current = syncDraftContext(input.state, {
    issueKey: input.state.issueKey,
    accountId: input.state.accountId,
    link: input.link,
  });

  if (current.pendingSingle !== null) {
    const { command, idempotencyKey, itemId } = current.pendingSingle;
    const result = await input.sendControl(command, { idempotencyKey });
    if (result._tag === "error") {
      return {
        ...current,
        saving: false,
        items:
          itemId === null
            ? current.items
            : current.items.map((item) =>
                item.id === itemId ? { ...item, lastError: result.message } : item,
              ),
        errorMessage: result.message,
      };
    }
    const outcome = result.receipt.outcome;
    const commandKey = memoryItemKey(command.scope, command.statement.trim());
    const targetScope = memoryScopeFor(current.target);
    const matchedId =
      itemId ??
      current.items.find((item) => memoryItemKey(targetScope, item.statement.trim()) === commandKey)
        ?.id ??
      null;
    if (outcome._tag !== "batch" && isAppliedSingleOutcome(outcome)) {
      return {
        ...current,
        saving: false,
        pendingSingle: null,
        items:
          matchedId === null
            ? current.items
            : current.items.filter((item) => item.id !== matchedId),
        savedCount: matchedId === null ? current.savedCount : current.savedCount + 1,
        errorMessage: null,
      };
    }
    const detail = outcome._tag === "batch" ? "Unexpected response." : outcomeErrorMessage(outcome);
    return {
      ...current,
      saving: false,
      pendingSingle: null,
      items:
        matchedId === null
          ? current.items
          : current.items.map((item) =>
              item.id === matchedId ? { ...item, lastError: detail } : item,
            ),
      errorMessage: detail,
    };
  }

  if (current.pendingBatch !== null) {
    if (!input.link.batchControlSupported) {
      return {
        ...current,
        saving: false,
        legacyRelay: false,
        unresolvedBatch: true,
        errorMessage: UNRESOLVED_BATCH_MESSAGE,
      };
    }
    const { command, sentIds } = current.pendingBatch;
    const result = await input.sendControl(command);
    if (result._tag === "error") {
      if (result.batchUnsupported === true && result.batchUnresolved !== true) {
        return {
          ...current,
          saving: false,
          legacyRelay: true,
          unresolvedBatch: false,
          pendingBatch: null,
          errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
        };
      }
      return {
        ...current,
        saving: false,
        legacyRelay: false,
        unresolvedBatch: true,
        errorMessage: result.message,
      };
    }
    return applyBatchSaveReceipt(
      { ...current, pendingBatch: null, unresolvedBatch: false },
      sentIds,
      result.receipt.outcome,
    );
  }

  const hasUnresolvedBatch = current.unresolvedBatch || input.link.hasUnresolvedBatch === true;
  if (hasUnresolvedBatch) {
    if (!input.link.batchControlSupported) {
      return {
        ...current,
        saving: false,
        legacyRelay: false,
        unresolvedBatch: true,
        errorMessage: UNRESOLVED_BATCH_MESSAGE,
      };
    }
    const externalBatches = input.link.pendingMemoryBatches ?? [];
    if (externalBatches.length === 0) {
      return {
        ...current,
        saving: false,
        legacyRelay: false,
        unresolvedBatch: true,
        errorMessage: UNRESOLVED_BATCH_RECONCILE_MESSAGE,
      };
    }
    const reconciled: Array<{
      readonly command: BatchControl;
      readonly outcome: ControlOutcome;
    }> = [];
    for (const entry of externalBatches) {
      const result = await input.sendControl(
        entry.command,
        entry.idempotencyKey === undefined ? undefined : { idempotencyKey: entry.idempotencyKey },
      );
      if (result._tag === "error") {
        if (result.batchUnsupported === true && result.batchUnresolved !== true) {
          return {
            ...applyExternalPendingBatchReceipts(current, reconciled, false),
            legacyRelay: true,
            errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
          };
        }
        return applyExternalPendingBatchReceipts(current, reconciled, true, result.message);
      }
      if (
        result.receipt.outcome._tag === "rejected" &&
        result.receipt.outcome.reason === "not-enabled"
      ) {
        return {
          ...applyExternalPendingBatchReceipts(current, reconciled, false),
          legacyRelay: true,
          errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
        };
      }
      reconciled.push({ command: entry.command, outcome: result.receipt.outcome });
    }
    return applyExternalPendingBatchReceipts(current, reconciled, false);
  }

  if (current.relinkPending) {
    return {
      ...current,
      saving: false,
      errorMessage: msg(
        "Project link changed while drafts were open. Confirm the target before saving.",
      ),
    };
  }
  const selected = selectedValidDrafts(current);
  if (selected.length === 0) {
    return {
      ...current,
      saving: false,
      errorMessage: msg("Select at least one non-empty memory to save."),
    };
  }

  if (current.linkProject && current.target._tag === "project" && input.link.canLinkProject) {
    const linkResult = await input.sendControl({
      _tag: "confirm-project-link",
      environmentId: input.environmentId,
      localProjectId: input.projectId,
      sharedProjectId: current.target.sharedProjectId,
      expectedGeneration: input.link.expectedGeneration,
    });
    if (linkResult._tag === "error") {
      return {
        ...current,
        saving: false,
        errorMessage: mSource(msg`Could not link project: ${{ message: linkResult.message }}`),
      };
    }
    const linkOutcome = linkResult.receipt.outcome;
    if (linkOutcome._tag === "batch" || !isAppliedSingleOutcome(linkOutcome)) {
      const detail =
        linkOutcome._tag === "batch"
          ? "Unexpected link response."
          : outcomeErrorMessage(linkOutcome);
      return {
        ...current,
        saving: false,
        errorMessage: mSource(msg`Could not link project: ${{ detail }}`),
      };
    }
    current = {
      ...current,
      linkProject: false,
      pendingLinkKey: `${current.target.sharedProjectId}:${(input.link.expectedGeneration ?? 0) + 1}`,
    };
  }

  if (!current.legacyRelay && input.link.batchControlSupported) {
    const command = buildBatchSaveCommand(selected, current.target);
    const sentIds = selected.map((item) => item.id);
    const result = await input.sendControl(command);
    if (result._tag === "error") {
      if (result.batchUnsupported === true && result.batchUnresolved !== true) {
        return {
          ...current,
          saving: false,
          legacyRelay: true,
          unresolvedBatch: false,
          pendingBatch: null,
          errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
        };
      }
      return {
        ...current,
        saving: false,
        legacyRelay: false,
        unresolvedBatch: true,
        pendingBatch: { command, sentIds },
        errorMessage: result.message,
      };
    }
    return applyBatchSaveReceipt(
      { ...current, pendingBatch: null, unresolvedBatch: false },
      sentIds,
      result.receipt.outcome,
    );
  }

  const scope = memoryScopeFor(current.target);
  const appliedIds = new Set<string>();
  const errorsById = new Map<string, string>();
  let transportError: string | null = null;
  let pendingSingle: IssueMemoryPendingSingle | null = null;
  const createKey = input.createIdempotencyKey ?? defaultIdempotencyKey;
  for (const item of selected) {
    const command: CorrectMemoryCommand = {
      _tag: "correct-memory",
      scope,
      statement: item.statement.trim(),
      supersedes: null,
    };
    const idempotencyKey = createKey();
    const result = await input.sendControl(command, { idempotencyKey });
    if (result._tag === "error") {
      transportError = result.message;
      errorsById.set(item.id, result.message);
      pendingSingle = { command, idempotencyKey, itemId: item.id };
      break;
    }
    const outcome = result.receipt.outcome;
    if (outcome._tag !== "batch" && isAppliedSingleOutcome(outcome)) {
      appliedIds.add(item.id);
    } else {
      const detail =
        outcome._tag === "batch" ? "Unexpected response." : outcomeErrorMessage(outcome);
      errorsById.set(item.id, detail);
    }
  }
  const remaining = current.items
    .filter((item) => !appliedIds.has(item.id))
    .map((item) => {
      const itemError = errorsById.get(item.id);
      return itemError === undefined ? item : { ...item, lastError: itemError };
    });
  const savedCount = current.savedCount + appliedIds.size;
  const failedCount = errorsById.size;
  return {
    ...current,
    saving: false,
    legacyRelay: true,
    pendingSingle,
    items: remaining,
    savedCount,
    errorMessage:
      transportError !== null
        ? appliedIds.size > 0
          ? mSource(
              msg`Saved ${{ saved: appliedIds.size }} memories before an error: ${{ error: transportError }}. Remaining edits were kept.`,
            )
          : transportError
        : failedCount > 0
          ? mSource(
              msg`Saved ${{ saved: appliedIds.size }} memories. ${{ failed: failedCount }} failed and kept your edits.`,
            )
          : null,
  };
}

export function classifyControlError(
  error: unknown,
  context?: {
    readonly pendingBatches?: ReadonlyArray<PendingBatchStatus>;
  },
): Extract<IssueMemoryControlSendResult, { readonly _tag: "error" }> {
  if (isManagedRelaySharedContextError(error)) {
    const batchUnresolved =
      error.failure === "unavailable" &&
      (hasUnresolvedMemoryBatch(context?.pendingBatches) ||
        isUnresolvedBatchDowngradeCause(error.cause));
    if (batchUnresolved) {
      return {
        _tag: "error",
        message: UNRESOLVED_BATCH_MESSAGE,
        batchUnsupported: false,
        batchUnresolved: true,
      };
    }
    return {
      _tag: "error",
      message: error.message,
      batchUnsupported: error.failure === "unavailable",
      batchUnresolved: false,
    };
  }
  return {
    _tag: "error",
    message:
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : msg("Could not save memories to shared context."),
    batchUnsupported: false,
    batchUnresolved: false,
  };
}

export function formatCoverageSummary(coverage: IssueMemorySourceCoverage): string {
  const parts: Array<string> = [];
  const commentLabel =
    coverage.comments.read === 1 ? "1 comment" : `${coverage.comments.read} comments`;
  parts.push(coverage.comments.older ? `${commentLabel} (older comments skipped)` : commentLabel);
  if (coverage.linkedThreads > 0) {
    parts.push(
      coverage.linkedThreads === 1 ? "1 linked thread" : `${coverage.linkedThreads} linked threads`,
    );
  }
  if (coverage.internalNotes) {
    parts.push("internal notes included");
  }
  if (coverage.truncated !== null) {
    const keptKiB = Math.max(1, Math.round(coverage.truncated.keptBytes / 1024));
    parts.push(`trimmed to ${keptKiB} KiB`);
  }
  return mSource(msg`Read ${{ summary: parts.join(" · ") }}.`);
}
