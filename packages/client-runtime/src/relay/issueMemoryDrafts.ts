import type {
  EnvironmentId,
  IssueMemoryDraft,
  IssueMemoryDraftResult,
  IssueMemorySourceCoverage,
  ProjectId,
} from "@cocode/contracts";
import {
  type AccountOverview,
  type BatchControl,
  type BatchControlItem,
  type ControlOutcome,
  type ControlReceipt,
  type ControlRejection,
  type DirectAccountControlCommand,
  type LinkGeneration,
  type SharedProject,
  type SharedProjectId,
  type SingleControlOutcome,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { ManagedRelaySharedContextError } from "./managedRelay.ts";
import { isBatchControlSupported } from "./sharedContextBatch.ts";

const isManagedRelaySharedContextError = Schema.is(ManagedRelaySharedContextError);

type CorrectMemoryScope = Extract<BatchControlItem, { readonly _tag: "correct-memory" }>["scope"];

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

interface PendingBatchStatus {
  readonly command: BatchControl;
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

function hasUnresolvedMemoryBatch(
  pendingBatches: ReadonlyArray<PendingBatchStatus> | undefined,
): boolean {
  return (
    pendingBatches?.some(
      (entry) =>
        (entry.ambiguous || entry.unresolvedDowngrade) &&
        entry.command.items.some((item) => item._tag === "correct-memory"),
    ) === true
  );
}

export function resolveIssueProjectLinkSnapshot(
  overview: AccountOverview | null,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  pendingBatches?: ReadonlyArray<PendingBatchStatus>,
): IssueProjectLinkSnapshot {
  const hasUnresolvedBatch =
    pendingBatches === undefined ? undefined : hasUnresolvedMemoryBatch(pendingBatches);
  if (overview === null) {
    return {
      linkedSharedProjectId: null,
      expectedGeneration: null,
      canLinkProject: false,
      linkKey: "none",
      sharedProjects: [],
      batchControlSupported: false,
      ...(hasUnresolvedBatch === undefined ? {} : { hasUnresolvedBatch }),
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
    ...(hasUnresolvedBatch === undefined ? {} : { hasUnresolvedBatch }),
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
    saving: false,
    savedCount: 0,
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
  const nextUnresolvedBatch =
    input.link.hasUnresolvedBatch === undefined
      ? state.unresolvedBatch
      : input.link.hasUnresolvedBatch;
  const nextLegacy = nextUnresolvedBatch
    ? false
    : state.legacyRelay || !input.link.batchControlSupported;
  if (state.pendingLinkKey !== null && input.link.linkKey === state.pendingLinkKey) {
    return {
      ...state,
      legacyRelay: nextLegacy,
      unresolvedBatch: nextUnresolvedBatch,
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
    nextUnresolvedBatch === state.unresolvedBatch
  ) {
    return state;
  }
  return {
    ...state,
    legacyRelay: nextLegacy,
    unresolvedBatch: nextUnresolvedBatch,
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
  const nextToken = state.requestToken + 1;
  const preserveTarget =
    state.issueKey === input.issueKey &&
    state.accountId === input.accountId &&
    state.phase !== "closed";
  const unresolvedBatch = input.link.hasUnresolvedBatch === true;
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
  if (state.phase !== "ready" || state.saving || state.relinkPending) return false;
  if (state.accountId === null) return false;
  const selected = state.items.filter((item) => item.selected);
  if (selected.length === 0) return false;
  return selected.every((item) => item.statement.trim().length > 0);
}

function describeControlRejection(reason: ControlRejection): string {
  switch (reason) {
    case "not-found":
      return "Target shared project was not found.";
    case "not-enabled":
      return "Shared context is not turned on for this account.";
    case "capacity":
      return "Shared context archive is full. Free space or raise the limit before saving.";
    case "stale-preview":
      return "Preview expired before confirmation. Retry saving.";
    case "stale-revision":
      return "Shared context changed. Retry saving this memory.";
    case "proposal-superseded":
      return "This item was superseded.";
    case "link-conflict":
      return "Project link changed on another device. Confirm the target and retry.";
    case "unknown-environment":
      return "This environment is not linked to shared context.";
    case "unqualified-profile":
      return "Shared context is not active for this account.";
    case "invalid-schedule":
      return "Invalid schedule parameter.";
    case "root-not-granted":
      return "Folder access was not granted.";
    case "idempotency-conflict":
      return "A conflicting control used the same request key. Retry saving.";
    case "requires-reviewed-digest":
      return "This control requires an individual reviewed confirmation.";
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
      return "Unexpected shared-context response. Retry saving.";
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
        errorMessage: "Shared context returned an unexpected batch receipt. Your edits were kept.",
      };
    case "batch": {
      if (outcome.items.length !== sentIds.length) {
        return {
          ...state,
          saving: false,
          errorMessage:
            "Shared context returned an unexpected batch receipt. Your edits were kept.",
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
              ? `Saved ${appliedIds.size} memories. ${failedCount} failed and kept your edits.`
              : `Could not save ${failedCount} selected memories. Your edits were kept.`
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

export async function executeDraftSave(input: {
  readonly state: IssueMemoryDraftSessionState;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly link: IssueProjectLinkSnapshot;
  readonly sendControl: (
    command: DirectAccountControlCommand,
  ) => Promise<IssueMemoryControlSendResult>;
}): Promise<IssueMemoryDraftSessionState> {
  let current = syncDraftContext(input.state, {
    issueKey: input.state.issueKey,
    accountId: input.state.accountId,
    link: input.link,
  });
  if (current.relinkPending) {
    return {
      ...current,
      saving: false,
      errorMessage:
        "Project link changed while drafts were open. Confirm the target before saving.",
    };
  }
  const selected = selectedValidDrafts(current);
  if (selected.length === 0) {
    return {
      ...current,
      saving: false,
      errorMessage: "Select at least one non-empty memory to save.",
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
        errorMessage: `Could not link project: ${linkResult.message}`,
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
        errorMessage: `Could not link project: ${detail}`,
      };
    }
    current = {
      ...current,
      linkProject: false,
      pendingLinkKey: `${current.target.sharedProjectId}:${(input.link.expectedGeneration ?? 0) + 1}`,
    };
  }

  const hasUnresolvedBatch = current.unresolvedBatch || input.link.hasUnresolvedBatch === true;

  if (hasUnresolvedBatch && !input.link.batchControlSupported) {
    return {
      ...current,
      saving: false,
      legacyRelay: false,
      unresolvedBatch: true,
      errorMessage: UNRESOLVED_BATCH_MESSAGE,
    };
  }

  if ((!current.legacyRelay || hasUnresolvedBatch) && input.link.batchControlSupported) {
    const command = buildBatchSaveCommand(selected, current.target);
    const result = await input.sendControl(command);
    if (result._tag === "error") {
      if (result.batchUnresolved === true) {
        return {
          ...current,
          saving: false,
          legacyRelay: false,
          unresolvedBatch: true,
          errorMessage: result.message,
        };
      }
      if (result.batchUnsupported === true) {
        return {
          ...current,
          saving: false,
          legacyRelay: true,
          unresolvedBatch: false,
          errorMessage: LEGACY_BATCH_UNSUPPORTED_MESSAGE,
        };
      }
      return {
        ...current,
        saving: false,
        errorMessage: result.message,
      };
    }
    return applyBatchSaveReceipt(
      { ...current, unresolvedBatch: false },
      selected.map((item) => item.id),
      result.receipt.outcome,
    );
  }

  const scope = memoryScopeFor(current.target);
  const appliedIds = new Set<string>();
  const errorsById = new Map<string, string>();
  let transportError: string | null = null;
  for (const item of selected) {
    const result = await input.sendControl({
      _tag: "correct-memory",
      scope,
      statement: item.statement.trim(),
      supersedes: null,
    });
    if (result._tag === "error") {
      transportError = result.message;
      errorsById.set(item.id, result.message);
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
    items: remaining,
    savedCount,
    errorMessage:
      transportError !== null
        ? appliedIds.size > 0
          ? `Saved ${appliedIds.size} memories before an error: ${transportError}. Remaining edits were kept.`
          : transportError
        : failedCount > 0
          ? `Saved ${appliedIds.size} memories. ${failedCount} failed and kept your edits.`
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
        : "Could not save memories to shared context.",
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
  return `Read ${parts.join(" · ")}.`;
}
