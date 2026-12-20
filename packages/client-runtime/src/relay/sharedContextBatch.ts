import {
  BATCH_CONTROL_ITEM_LIMIT,
  FORGET_BATCH_LIMIT,
  type AccountOverview,
  type BatchControlItem,
  type ControlReceipt,
  type ControlRequest,
  type ControlRequestId,
  type DirectAccountControlCommand,
  type RecordId,
  type RecordRef,
  type SharedRecord,
  type Suppression,
} from "@cocode/contracts/sharedContext";
import { msg } from "gt-i18n";
import { confirmed, control, type PanelAction } from "./sharedContextPanel.ts";
import {
  RECORD_FILTERS,
  type RecordFilter,
  type RecordRow,
  type RequestRow,
  type RowAction,
} from "./sharedContextPage/model.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

export interface BatchToolbarAction<Key extends string = string> {
  readonly key: "accept" | "dismiss" | "keep-current" | "forget" | "approve" | "reject";
  readonly label: string;
  readonly intent: PanelAction;
  readonly itemKeys: ReadonlyArray<Key>;
  readonly destructive: boolean;
}

export interface RequestBatchToolbar {
  readonly actions: ReadonlyArray<BatchToolbarAction<ControlRequestId>>;
  readonly destructiveNote: string | null;
}

export interface RecordSwipeActions {
  readonly accept: RowAction;
  readonly dismiss: RowAction;
}

export interface RequestSwipeActions {
  readonly approve: RowAction | null;
  readonly reject: RowAction;
}

const DESTRUCTIVE_REQUEST_NOTE =
  "Destructive requests must be reviewed one by one before approval. You can still reject them in bulk.";
const REVIEW_REQUIRED_REQUEST_NOTE =
  "Some selected requests need individual review before approval. You can still reject them in bulk.";

const recordRef = (record: SharedRecord): RecordRef => ({
  recordId: record.recordId,
  revision: record.revision,
});

export function isBatchControlSupported(overview: AccountOverview): boolean {
  return overview.capabilities?.batchControl === true;
}

function isActiveMemory(record: SharedRecord, data: SharedContextAccountData): boolean {
  if (record.body._tag !== "memory") return false;
  const suppressions: ReadonlyArray<Suppression> =
    data.recordSuppressions ?? data.overview.suppressions;
  return !suppressions.some(
    (suppression) =>
      suppression.state === "active" &&
      suppression.record.recordId === record.recordId &&
      suppression.record.revision === record.revision,
  );
}

function isSelectableRecord(record: SharedRecord, data: SharedContextAccountData): boolean {
  switch (record.body._tag) {
    case "review-item":
    case "plan-proposal":
      return true;
    case "memory":
      return isActiveMemory(record, data);
    case "correction":
    case "accepted-plan":
    case "progress":
    case "working-snapshot":
      return false;
    default: {
      const unhandled: never = record.body;
      return unhandled;
    }
  }
}

export function selectableRecordIds(
  data: SharedContextAccountData,
  filter: RecordFilter,
): ReadonlyArray<RecordId> {
  const kinds: ReadonlyArray<string> = RECORD_FILTERS[filter].kinds;
  return data.records
    .filter((record) => kinds.includes(record.body._tag) && isSelectableRecord(record, data))
    .map((record) => record.recordId);
}

export function selectableRequestIds(
  data: SharedContextAccountData,
): ReadonlyArray<ControlRequestId> {
  return data.overview.pendingRequests
    .filter((request) => request.state === "pending")
    .map((request) => request.requestId);
}

export function toggleSelection<T extends string>(
  selected: ReadonlySet<T>,
  id: T,
  limit = BATCH_CONTROL_ITEM_LIMIT,
): ReadonlySet<T> {
  if (selected.has(id)) {
    const next = new Set(selected);
    next.delete(id);
    return next;
  }
  if (selected.size >= limit) return selected;
  const next = new Set(selected);
  next.add(id);
  return next;
}

export function selectAllLoaded<T extends string>(
  loadedIds: ReadonlyArray<T>,
  limit = BATCH_CONTROL_ITEM_LIMIT,
): ReadonlySet<T> {
  return new Set(loadedIds.slice(0, limit));
}

export function pruneSelection<T extends string>(
  selected: ReadonlySet<T>,
  loadedIds: ReadonlyArray<T>,
): ReadonlySet<T> {
  if (selected.size === 0) return selected;
  const loaded = new Set(loadedIds);
  let changed = false;
  const next = new Set<T>();
  for (const id of selected) {
    if (loaded.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  return changed ? next : selected;
}

function isDestructiveControlRequest(request: ControlRequest): boolean {
  return request.command._tag === "delete-scope" || request.command._tag === "forget-memory";
}

function isBatchApprovableRequest(request: ControlRequest): boolean {
  if (request.state !== "pending") return false;
  switch (request.command._tag) {
    case "delete-scope":
    case "forget-memory":
    case "authorize-import":
    case "decide-proposal":
    case "resolve-review":
    case "decide-control-request":
      return false;
    case "correct-memory":
      return request.command.supersedes === null;
    case "enable-shared-context":
    case "set-storage-limit":
    case "create-shared-project":
    case "confirm-project-link":
    case "set-work-scope":
    case "unlink-project":
    case "set-capture":
    case "reverse-suppression":
    case "set-routine":
    case "request-run-now":
    case "set-exposure":
    case "set-provider-root":
      return true;
    default: {
      const unhandled: never = request.command;
      return unhandled;
    }
  }
}

export function recordBatchActions(
  data: SharedContextAccountData,
  selectedIds: ReadonlySet<RecordId>,
): ReadonlyArray<BatchToolbarAction<RecordId>> {
  if (selectedIds.size === 0 || !isBatchControlSupported(data.overview)) return [];
  const selected = data.records.filter(
    (record) => selectedIds.has(record.recordId) && isSelectableRecord(record, data),
  );
  if (selected.length === 0) return [];

  const triage = selected.filter(
    (record) => record.body._tag === "review-item" || record.body._tag === "plan-proposal",
  );
  const contestedReviews = selected.filter(
    (record) => record.body._tag === "review-item" && record.body.contests !== null,
  );
  const memories = selected.filter((record) => isActiveMemory(record, data));
  const mixed = triage.length > 0 && memories.length > 0;
  const actions: Array<BatchToolbarAction<RecordId>> = [];

  if (triage.length > 0) {
    const capped = triage.slice(0, BATCH_CONTROL_ITEM_LIMIT);
    const acceptItems: Array<BatchControlItem> = [];
    const dismissItems: Array<BatchControlItem> = [];
    const itemKeys: Array<RecordId> = [];
    let hasReviews = false;
    let hasProposals = false;
    for (const record of capped) {
      if (record.body._tag === "review-item") {
        hasReviews = true;
        acceptItems.push({
          _tag: "resolve-review",
          reviewItem: recordRef(record),
          resolution: "accept-candidate",
        });
        dismissItems.push({
          _tag: "resolve-review",
          reviewItem: recordRef(record),
          resolution: "dismiss",
        });
        itemKeys.push(record.recordId);
      } else if (record.body._tag === "plan-proposal") {
        hasProposals = true;
        acceptItems.push({
          _tag: "decide-proposal",
          proposal: recordRef(record),
          sharedProjectId: record.body.sharedProjectId,
          decision: "accept",
        });
        dismissItems.push({
          _tag: "decide-proposal",
          proposal: recordRef(record),
          sharedProjectId: record.body.sharedProjectId,
          decision: "reject",
        });
        itemKeys.push(record.recordId);
      }
    }
    const suffix = mixed ? ` (${itemKeys.length})` : "";
    const acceptLabel = `Accept${suffix}`;
    const dismissBase =
      hasReviews && hasProposals ? "Dismiss / Reject" : hasProposals ? "Reject" : "Dismiss";
    const dismissLabel = `${dismissBase}${suffix}`;
    actions.push({
      key: "accept",
      label: acceptLabel,
      intent: control(acceptLabel, { _tag: "batch-control", items: acceptItems }),
      itemKeys,
      destructive: false,
    });
    if (contestedReviews.length > 0 && contestedReviews.length === triage.length && !mixed) {
      const keepCapped = contestedReviews.slice(0, BATCH_CONTROL_ITEM_LIMIT);
      const keepItems: Array<BatchControlItem> = keepCapped.map((record) => ({
        _tag: "resolve-review",
        reviewItem: recordRef(record),
        resolution: "keep-current",
      }));
      const keepLabel = msg("Keep current");
      actions.push({
        key: "keep-current",
        label: keepLabel,
        intent: control(keepLabel, { _tag: "batch-control", items: keepItems }),
        itemKeys: keepCapped.map((record) => record.recordId),
        destructive: false,
      });
    }
    actions.push({
      key: "dismiss",
      label: dismissLabel,
      intent: control(dismissLabel, { _tag: "batch-control", items: dismissItems }),
      itemKeys,
      destructive: false,
    });
  }

  if (memories.length > 0) {
    const capped = memories.slice(0, FORGET_BATCH_LIMIT);
    const label = mixed ? `Forget (${capped.length})` : "Forget";
    actions.push({
      key: "forget",
      label,
      intent: {
        kind: "forget-batch",
        label,
        records: capped.map(recordRef),
      },
      itemKeys: capped.map((record) => record.recordId),
      destructive: true,
    });
  }

  return actions;
}

export function requestBatchActions(
  data: SharedContextAccountData,
  selectedIds: ReadonlySet<ControlRequestId>,
): RequestBatchToolbar {
  if (selectedIds.size === 0 || !isBatchControlSupported(data.overview)) {
    return { actions: [], destructiveNote: null };
  }
  const selected = data.overview.pendingRequests
    .filter((request) => request.state === "pending" && selectedIds.has(request.requestId))
    .slice(0, BATCH_CONTROL_ITEM_LIMIT);
  if (selected.length === 0) return { actions: [], destructiveNote: null };

  const hasDestructive = selected.some(isDestructiveControlRequest);
  const allApprovable = selected.every(isBatchApprovableRequest);
  const itemKeys = selected.map((request) => request.requestId);
  const actions: Array<BatchToolbarAction<ControlRequestId>> = [];

  if (allApprovable) {
    const approveLabel = msg("Approve");
    actions.push({
      key: "approve",
      label: approveLabel,
      intent: control(approveLabel, {
        _tag: "batch-control",
        items: selected.map((request) => ({
          _tag: "decide-control-request",
          requestId: request.requestId,
          decision: "accept",
        })),
      }),
      itemKeys,
      destructive: false,
    });
  }

  const rejectLabel = msg("Reject");
  actions.push({
    key: "reject",
    label: rejectLabel,
    intent: control(rejectLabel, {
      _tag: "batch-control",
      items: selected.map((request) => ({
        _tag: "decide-control-request",
        requestId: request.requestId,
        decision: "reject",
      })),
    }),
    itemKeys,
    destructive: false,
  });

  return {
    actions,
    destructiveNote: allApprovable
      ? null
      : hasDestructive
        ? DESTRUCTIVE_REQUEST_NOTE
        : REVIEW_REQUIRED_REQUEST_NOTE,
  };
}

export function reconcileSelectionAfterReceipt<T extends string>(
  selected: ReadonlySet<T>,
  submittedKeys: ReadonlyArray<T>,
  command: DirectAccountControlCommand,
  receipt: ControlReceipt,
): ReadonlySet<T> {
  if (selected.size === 0 || submittedKeys.length === 0) return selected;
  const settled = new Set<string>();
  if (receipt.outcome._tag === "batch" && command._tag === "batch-control") {
    if (
      command.items.length === 1 &&
      command.items[0]?._tag === "forget-memories" &&
      receipt.outcome.items[0] !== undefined
    ) {
      if (receipt.outcome.items[0]._tag !== "rejected") {
        for (const ref of command.items[0].records) settled.add(ref.recordId);
      }
    } else {
      const count = Math.min(submittedKeys.length, receipt.outcome.items.length);
      for (let index = 0; index < count; index += 1) {
        const outcome = receipt.outcome.items[index];
        const key = submittedKeys[index];
        if (outcome !== undefined && key !== undefined && outcome._tag !== "rejected") {
          settled.add(key);
        }
      }
    }
  } else if (receipt.outcome._tag !== "rejected") {
    for (const key of submittedKeys) settled.add(key);
  }
  if (settled.size === 0) return selected;
  const next = new Set<T>();
  for (const key of selected) {
    if (!settled.has(key)) next.add(key);
  }
  return next;
}

export function recordSwipeActions(row: RecordRow): RecordSwipeActions | null {
  if (row.kind === "review-item") {
    const accept = row.decisions.find(
      (action) =>
        action.intent.kind === "control" &&
        action.intent.command._tag === "resolve-review" &&
        action.intent.command.resolution === "accept-candidate",
    );
    const dismiss = row.decisions.find(
      (action) =>
        action.intent.kind === "control" &&
        action.intent.command._tag === "resolve-review" &&
        action.intent.command.resolution === "dismiss",
    );
    if (accept === undefined || dismiss === undefined) return null;
    return { accept, dismiss };
  }
  if (row.kind === "plan-proposal") {
    const accept = row.decisions.find(
      (action) =>
        action.intent.kind === "control" &&
        action.intent.command._tag === "decide-proposal" &&
        action.intent.command.decision === "accept",
    );
    const dismiss = row.decisions.find(
      (action) =>
        action.intent.kind === "control" &&
        action.intent.command._tag === "decide-proposal" &&
        action.intent.command.decision === "reject",
    );
    if (accept === undefined || dismiss === undefined) return null;
    return { accept, dismiss };
  }
  return null;
}

export function requestSwipeActions(row: RequestRow): RequestSwipeActions {
  const approve: RowAction | null =
    row.approve !== null && row.approve.intent.kind === "control"
      ? { ...row.approve, intent: confirmed(row.approve.intent) }
      : null;
  return { approve, reject: row.reject };
}
