import type { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  LinkGeneration,
  RECORD_IDS_LIMIT,
  type AccountId,
  type AccountQuery,
  type AccountQueryResult,
  type ContentDigest,
  type ControlReceipt,
  type DirectAccountControlCommand,
  type ProviderRootGrant,
  type RecordId,
  type RecordRef,
  type SharedRecord,
} from "@cocode/contracts/sharedContext";
import type {
  PartitionHoldReason,
  SharedContextEnqueueImportResult,
  SharedContextEnqueueImportInput,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import type * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import { mSource, msg } from "gt-i18n";
import type { EnvironmentConnectionPresentation } from "../connection/presentation.ts";
import { squashAtomCommandFailure, type AtomCommandResult } from "../state/runtime.ts";
import { enqueueOutcome, type ImportApprovalPorts } from "./sharedContextLocal.ts";
import {
  buildControl,
  confirmed,
  control,
  previewResult,
  receiptMessage,
  workScopePage,
  workScopeQuery,
  type BatchLine,
  type PanelAction,
  type PanelForm,
} from "./sharedContextPanel.ts";
import {
  linkMemoryForm,
  matchesCheckout,
  maskedProjectMemory,
  startProjectMemory,
  type RememberProjectMemory,
  type ProjectApproval,
} from "./sharedContextPage/projectMemory.ts";
import { projectLessonForm } from "./sharedContextPage/records.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

export interface EnvironmentAccess {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly connected: boolean;
  readonly canWriteSettings: boolean;
  readonly canReadFiles: boolean;
}

export interface PairedEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: Pick<EnvironmentConnectionPresentation, "phase">;
  readonly serverConfig: object | null;
}

export interface CheckTarget {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly projectId: ProjectId;
  readonly accountId: AccountId;
}

export type Intent =
  | PanelAction
  | RememberProjectMemory
  | {
      readonly kind: "clear-held";
      readonly label: string;
      readonly environmentId: EnvironmentId;
      readonly name: string;
      readonly accountId: AccountId;
      readonly reason: PartitionHoldReason;
      readonly confirmed: boolean;
    };

export type Step =
  | {
      readonly kind: "form";
      readonly form: PanelForm;
      readonly pages: ReadonlyArray<PanelAction>;
    }
  | {
      readonly kind: "confirm";
      readonly title: string;
      readonly text: string;
      readonly confirm: Intent;
      readonly destructive: boolean;
    }
  | {
      readonly kind: "review";
      readonly title: string;
      readonly text: string;
      readonly confirm: PanelAction | null;
      readonly lines: ReadonlyArray<BatchLine>;
      readonly destructive: boolean;
    }
  | { readonly kind: "scan"; readonly root: ProviderRootGrant };

export interface Notice {
  readonly tone: "success" | "error";
  readonly text: string;
}

export interface EnvironmentChecks {
  readonly checking: ReadonlySet<EnvironmentId>;
  readonly statuses: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
  readonly failed: ReadonlyMap<EnvironmentId, string>;
  readonly checkedAt: ReadonlyMap<EnvironmentId, DateTime.Utc>;
}

export interface FlowState {
  readonly step: Step | null;
  readonly notice: Notice | null;
  readonly pending: boolean;
  readonly checks: EnvironmentChecks;
}

export interface FlowPorts extends Pick<ImportApprovalPorts, "isCurrent" | "control" | "query"> {
  readonly now: () => DateTime.Utc;
  readonly status: (
    environmentId: EnvironmentId,
    input: {
      readonly projectId: ProjectId;
      readonly accountId: AccountId;
      readonly threadId?: ThreadId;
    },
  ) => Promise<AtomCommandResult<SharedContextStatusResult, unknown>>;
  readonly removeHeld: (
    environmentId: EnvironmentId,
    accountId: AccountId,
  ) => Promise<AtomCommandResult<void, unknown>>;
  readonly enqueue: (
    environmentId: EnvironmentId,
    input: typeof SharedContextEnqueueImportInput.Type,
  ) => Promise<AtomCommandResult<SharedContextEnqueueImportResult, unknown>>;
}

export type FlowData = SharedContextAccountData | null;

export type FolderPicker =
  | { readonly kind: "browse"; readonly environmentId: EnvironmentId }
  | { readonly kind: "typed"; readonly reason: string };

interface Outcome {
  readonly step: Step | null;
  readonly notice: Notice | null;
  readonly cleared?: EnvironmentId;
  readonly receipt?: ControlReceipt;
}

type Checked =
  | {
      readonly environmentId: EnvironmentId;
      readonly kind: "status";
      readonly status: SharedContextStatusResult;
    }
  | { readonly environmentId: EnvironmentId; readonly kind: "failed"; readonly text: string };

export const HELD_DATA_MEANING = {
  unlinked:
    "This environment is not linked to CoCode Connect. Its local shared data is held until you link it again.",
  "account-switched":
    "This environment now shares with a different account. Its local shared data for this account is held.",
  revoked:
    "This environment's link to your account was revoked. Link it again in CoCode Connect, then clear the held data to share from it again.",
  "relink-required":
    "This environment needed a new link. After you link it again in CoCode Connect, clear the held data to share from it again.",
  "recovery-hold":
    "Sharing is paused while CoCode Connect checks your account data. It resumes on its own after the check.",
} satisfies Record<PartitionHoldReason, string>;

const idle: FlowState = {
  step: null,
  notice: null,
  pending: false,
  checks: { checking: new Set(), statuses: new Map(), failed: new Map(), checkedAt: new Map() },
};

const failure = (error: unknown): Notice => ({
  tone: "error",
  text: error instanceof Error ? error.message : msg("The request could not finish. Try again."),
});

export function createFlow(ports: FlowPorts) {
  let state = idle;
  const listeners = new Set<() => void>();
  const set = (next: FlowState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const settle = async (
    work: (from: Step | null) => Promise<Outcome>,
  ): Promise<ControlReceipt | null> => {
    if (state.pending || !ports.isCurrent()) return null;
    const from = state.step;
    set({ ...state, notice: null, pending: true });
    const outcome = await work(from).catch((error: unknown): Outcome => ({
      step: from,
      notice: failure(error),
    }));
    if (!ports.isCurrent()) {
      set(idle);
      return null;
    }
    set({
      ...state,
      step: outcome.step,
      notice: outcome.notice,
      pending: false,
      checks: outcome.cleared === undefined ? state.checks : uncheck(state.checks, outcome.cleared),
    });
    return outcome.receipt ?? null;
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    run: (intent: Intent, data: FlowData) => settle((from) => runIntent(intent, data, ports, from)),
    submit: (values: Readonly<Record<string, string>>) =>
      settle((from) => submitForm(from, values, ports)),
    close() {
      if (!state.pending) set({ ...state, step: null, notice: null });
    },
    async checkEnvironments(targets: ReadonlyArray<CheckTarget>) {
      const fresh = targets.filter((item) => !state.checks.checking.has(item.environmentId));
      if (fresh.length === 0 || !ports.isCurrent()) return;
      const ids = new Set(fresh.map((item) => item.environmentId));
      set({
        ...state,
        checks: { ...state.checks, checking: new Set([...state.checks.checking, ...ids]) },
      });
      const checked = await Promise.all(fresh.map((target) => checkEnvironment(target, ports)));
      if (!ports.isCurrent()) {
        set(idle);
        return;
      }
      const statuses = new Map(state.checks.statuses);
      const failed = new Map(state.checks.failed);
      const checkedAt = new Map(state.checks.checkedAt);
      const now = ports.now();
      for (const item of checked) {
        if (item.kind === "status") {
          statuses.set(item.environmentId, item.status);
          failed.delete(item.environmentId);
          checkedAt.set(item.environmentId, now);
        } else {
          statuses.delete(item.environmentId);
          failed.set(item.environmentId, item.text);
          checkedAt.delete(item.environmentId);
        }
      }
      const checking = new Set([...state.checks.checking].filter((id) => !ids.has(id)));
      set({ ...state, checks: { checking, statuses, failed, checkedAt } });
    },
  };
}

export type Flow = ReturnType<typeof createFlow>;

export const isChecking = (checks: EnvironmentChecks, targets: ReadonlyArray<CheckTarget>) =>
  targets.length > 0 && targets.every((target) => checks.checking.has(target.environmentId));

export function environmentAccess(input: {
  readonly paired: ReadonlyArray<PairedEnvironment>;
  readonly settingsWrite: ReadonlySet<EnvironmentId>;
  readonly filesystemRead: ReadonlySet<EnvironmentId>;
  readonly linked: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}): ReadonlyArray<EnvironmentAccess> {
  const paired = input.paired.map((environment): EnvironmentAccess => ({
    environmentId: environment.environmentId,
    name: environment.label,
    connected: environment.connection.phase === "connected" && environment.serverConfig !== null,
    canWriteSettings: input.settingsWrite.has(environment.environmentId),
    canReadFiles: input.filesystemRead.has(environment.environmentId),
  }));
  const known = new Set(paired.map((environment) => environment.environmentId));
  return [
    ...paired,
    ...input.linked
      .filter((record) => !known.has(record.environmentId))
      .map((record): EnvironmentAccess => ({
        environmentId: record.environmentId,
        name: record.label,
        connected: false,
        canWriteSettings: false,
        canReadFiles: false,
      })),
  ];
}

export function clearHeldData(
  environment: EnvironmentAccess,
  status: SharedContextStatusResult,
): Intent | null {
  if (
    status.availability.kind !== "held" ||
    status.availability.reason === "recovery-hold" ||
    !environment.connected ||
    !environment.canWriteSettings
  )
    return null;
  return {
    kind: "clear-held",
    label: msg("Clear held data"),
    environmentId: environment.environmentId,
    name: environment.name,
    accountId: status.availability.accountId,
    reason: status.availability.reason,
    confirmed: false,
  };
}

export function folderPicker(
  environments: ReadonlyArray<EnvironmentAccess>,
  chosen: string,
): FolderPicker {
  const environment = environments.find((item) => item.environmentId === chosen);
  if (environment === undefined)
    return { kind: "typed", reason: "Choose an environment to browse its folders." };
  if (!environment.connected)
    return {
      kind: "typed",
      reason: `${environment.name} is not connected from this device. Type the folder path.`,
    };
  if (!environment.canReadFiles)
    return {
      kind: "typed",
      reason: `This connection cannot read files on ${environment.name}. Type the folder path.`,
    };
  return { kind: "browse", environmentId: environment.environmentId };
}

async function runIntent(
  intent: Intent,
  data: FlowData,
  ports: FlowPorts,
  from: Step | null,
): Promise<Outcome> {
  switch (intent.kind) {
    case "remember": {
      const step = data && startProjectMemory(data.overview, intent);
      return {
        step,
        notice:
          step === null
            ? {
                tone: "error",
                text: msg("Link this environment to your account before saving a project memory."),
              }
            : null,
      };
    }
    case "form":
      return { step: { kind: "form", form: intent.form, pages: [] }, notice: null };
    case "scan":
      return { step: { kind: "scan", root: intent.root }, notice: null };
    case "control":
      return intent.confirmation === undefined
        ? save(intent.command, ports, from, intent.reviewedPreviewDigest)
        : {
            step: {
              kind: "confirm",
              title: intent.label,
              text: intent.confirmation,
              confirm: confirmed(intent),
              destructive: intent.destructive === true,
            },
            notice: null,
          };
    case "clear-held":
      return intent.confirmed
        ? clearHeld(intent, ports, from)
        : {
            step: {
              kind: "confirm",
              title: intent.label,
              text: mSource(
                msg`Clear held local shared data on ${{ name: intent.name }}? ${{ meaning: HELD_DATA_MEANING[intent.reason] }} Uploads that were not sent are discarded. Cloud history stays.`,
              ),
              confirm: { ...intent, confirmed: true },
              destructive: true,
            },
            notice: null,
          };
    case "retry-import": {
      const result = await ports.enqueue(intent.environmentId, {
        previewId: intent.previewId,
        importGrantId: intent.importGrantId,
      });
      if (result._tag === "Failure")
        return { step: from, notice: failure(squashAtomCommandFailure(result)) };
      const outcome = enqueueOutcome(result.value);
      return {
        step: from,
        notice: { tone: outcome.queued ? "success" : "error", text: outcome.message },
      };
    }
    case "work-scope": {
      if (data === null) return { step: from, notice: null };
      const result = await ports.query(workScopeQuery(intent));
      if (result._tag === "Failure")
        return { step: from, notice: failure(squashAtomCommandFailure(result)) };
      const page = workScopePage(data, intent, result.value);
      if (Result.isFailure(page)) return { step: from, notice: failure(page.failure) };
      return {
        step: { kind: "form", form: page.success.form, pages: page.success.pages },
        notice: null,
      };
    }
    case "forget":
    case "forget-batch":
    case "delete":
    case "query": {
      if (data === null) return { step: from, notice: null };
      const result = await ports.query(previewQuery(intent));
      if (result._tag === "Failure")
        return { step: from, notice: failure(squashAtomCommandFailure(result)) };
      if (intent.kind === "forget-batch" && result.value._tag === "not-enabled") {
        return {
          step: from,
          notice: {
            tone: "error",
            text: msg(
              "Batch actions are not available on this relay yet. Forget memories one at a time instead.",
            ),
          },
        };
      }
      const exactKnown = await resolvePreviewRecords(result.value, data, ports);
      const { shown, extraLines } = displayPreviewResult(result.value);
      const preview = previewResult(
        shown,
        data,
        intent.kind === "query" ? intent.request : undefined,
        exactKnown,
      );
      return {
        step: {
          kind: "review",
          ...preview,
          text: appendExtraLines(preview.text, extraLines),
          destructive: preview.confirm?.kind === "control" && preview.confirm.destructive === true,
        },
        notice: null,
      };
    }
    default: {
      const unhandled: never = intent;
      return unhandled;
    }
  }
}

const PREVIEW_LOOKUPS = 20;
const LOCAL_HISTORY_FOOTER = "\n\nThis does not delete local provider history.";

const matchesRecordRef = (record: SharedRecord, ref: RecordRef): boolean =>
  record.recordId === ref.recordId && record.revision === ref.revision;

function previewTargetRefs(result: AccountQueryResult): ReadonlyArray<RecordRef> {
  if (result._tag === "forget-batch-preview") {
    return [
      ...result.preview.records.slice(0, 5),
      ...result.preview.collateral.slice(0, PREVIEW_LOOKUPS).map((item) => item.record),
    ];
  }
  if (result._tag === "forget-preview") {
    return [
      result.preview.record,
      ...result.preview.collateral.slice(0, PREVIEW_LOOKUPS).map((item) => item.record),
    ];
  }
  if (result._tag === "deletion-preview") {
    return result.preview.derived.slice(0, PREVIEW_LOOKUPS).map((item) => item.record);
  }
  return [];
}

function chunkRecordIds(ids: ReadonlyArray<RecordId>): ReadonlyArray<ReadonlyArray<RecordId>> {
  const chunks: Array<ReadonlyArray<RecordId>> = [];
  for (let index = 0; index < ids.length; index += RECORD_IDS_LIMIT) {
    chunks.push(ids.slice(index, index + RECORD_IDS_LIMIT));
  }
  return chunks;
}

async function resolvePreviewRecords(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  ports: FlowPorts,
): Promise<ReadonlyArray<SharedRecord>> {
  const targets = previewTargetRefs(result);
  if (targets.length === 0) return [];
  const loadedPool: ReadonlyArray<SharedRecord> = [
    ...data.records,
    ...(data.contestedRecords.kind === "loaded" ? data.contestedRecords.records : []),
  ];
  const exactKnown: Array<SharedRecord> = [];
  const missingIds: Array<RecordId> = [];
  const seenMissing = new Set<RecordId>();
  for (const ref of targets) {
    const cached = loadedPool.find((candidate) => matchesRecordRef(candidate, ref));
    if (cached !== undefined) {
      exactKnown.push(cached);
    } else if (!seenMissing.has(ref.recordId)) {
      seenMissing.add(ref.recordId);
      missingIds.push(ref.recordId);
    }
  }
  if (missingIds.length === 0) return exactKnown;
  const looked = await Promise.all(
    chunkRecordIds(missingIds).map((recordIds) => ports.query({ _tag: "record-ids", recordIds })),
  );
  for (const item of looked) {
    if (item._tag !== "Success" || item.value._tag !== "records") continue;
    for (const record of item.value.records) {
      if (targets.some((ref) => matchesRecordRef(record, ref))) {
        exactKnown.push(record);
      }
    }
  }
  return exactKnown;
}

function formatOverflowLine(refs: ReadonlyArray<RecordRef>): string {
  const ids = refs.map((ref) => ref.recordId).join(", ");
  return `${refs.length} more affected ${refs.length === 1 ? "record" : "records"}: ${ids}`;
}

function displayPreviewResult(result: AccountQueryResult): {
  readonly shown: AccountQueryResult;
  readonly extraLines: ReadonlyArray<string>;
} {
  if (result._tag === "forget-batch-preview") {
    const overflow = result.preview.collateral.slice(PREVIEW_LOOKUPS);
    if (overflow.length === 0) return { shown: result, extraLines: [] };
    return {
      shown: {
        _tag: "forget-batch-preview",
        preview: {
          ...result.preview,
          collateral: result.preview.collateral.slice(0, PREVIEW_LOOKUPS),
        },
      },
      extraLines: [formatOverflowLine(overflow.map((item) => item.record))],
    };
  }
  if (result._tag === "forget-preview") {
    const overflow = result.preview.collateral.slice(PREVIEW_LOOKUPS);
    if (overflow.length === 0) return { shown: result, extraLines: [] };
    return {
      shown: {
        _tag: "forget-preview",
        preview: {
          ...result.preview,
          collateral: result.preview.collateral.slice(0, PREVIEW_LOOKUPS),
        },
      },
      extraLines: [formatOverflowLine(overflow.map((item) => item.record))],
    };
  }
  if (result._tag === "deletion-preview") {
    const overflow = result.preview.derived.slice(PREVIEW_LOOKUPS);
    const omitted = result.preview.omitted?.derived ?? 0;
    if (overflow.length === 0 && omitted === 0) return { shown: result, extraLines: [] };
    const extraLines: Array<string> = [];
    if (overflow.length > 0) {
      extraLines.push(formatOverflowLine(overflow.map((item) => item.record)));
    }
    if (omitted > 0) {
      extraLines.push(
        `${omitted} additional affected ${omitted === 1 ? "record is" : "records are"} omitted from this preview and will also be affected.`,
      );
    }
    return {
      shown:
        overflow.length === 0
          ? result
          : {
              _tag: "deletion-preview",
              preview: {
                ...result.preview,
                derived: result.preview.derived.slice(0, PREVIEW_LOOKUPS),
              },
            },
      extraLines,
    };
  }
  return { shown: result, extraLines: [] };
}

function appendExtraLines(text: string, extraLines: ReadonlyArray<string>): string {
  if (extraLines.length === 0) return text;
  const block = `\n${extraLines.join("\n")}`;
  const footerIndex = text.indexOf(LOCAL_HISTORY_FOOTER);
  return footerIndex === -1
    ? `${text}${block}`
    : `${text.slice(0, footerIndex)}${block}${text.slice(footerIndex)}`;
}

function previewQuery(
  intent: Extract<PanelAction, { readonly kind: "forget" | "forget-batch" | "delete" | "query" }>,
): AccountQuery {
  switch (intent.kind) {
    case "forget":
      return { _tag: "forget-preview", record: intent.record };
    case "forget-batch":
      return { _tag: "forget-batch-preview", records: intent.records };
    case "delete":
      return intent.scope._tag === "account-archive"
        ? { _tag: "deletion-preview", scope: intent.scope, summary: true }
        : { _tag: "deletion-preview", scope: intent.scope };
    case "query":
      return intent.query._tag === "deletion-preview" &&
        intent.query.scope._tag === "account-archive"
        ? { ...intent.query, summary: true }
        : intent.query;
    default: {
      const unhandled: never = intent;
      return unhandled;
    }
  }
}

async function submitForm(
  from: Step | null,
  values: Readonly<Record<string, string>>,
  ports: FlowPorts,
): Promise<Outcome> {
  if (from?.kind !== "form") return { step: from, notice: null };
  const command = buildControl(from.form, values);
  if (Result.isFailure(command)) return { step: from, notice: failure(command.failure) };
  if (
    command.success._tag === "correct-memory" &&
    command.success.scope._tag === "project" &&
    command.success.statement !== maskedProjectMemory(command.success.statement)
  ) {
    return {
      step: from,
      notice: { tone: "error", text: msg("Remove credentials from the memory before saving it.") },
    };
  }
  if (from.form.projectMemory !== undefined)
    return submitProjectMemory(from, from.form.projectMemory, command.success, ports);
  const warning = from.form.confirm?.(values) ?? null;
  if (warning === null) return save(command.success, ports, from);
  const label = from.form.submitLabel;
  return {
    step: {
      kind: "confirm",
      title: label,
      text: warning,
      confirm: control(label, command.success),
      destructive: false,
    },
    notice: null,
  };
}

async function submitProjectMemory(
  from: Extract<Step, { kind: "form" }>,
  approval: ProjectApproval,
  command: DirectAccountControlCommand,
  ports: FlowPorts,
): Promise<Outcome> {
  const current = await ports.query({ _tag: "overview", summary: true });
  if (current._tag === "Failure")
    return { step: from, notice: failure(squashAtomCommandFailure(current)) };
  if (!ports.isCurrent()) return { step: null, notice: null };
  const changed: Notice = {
    tone: "error",
    text: msg("The project link changed. Check the destination and confirm again."),
  };
  if (current.value._tag !== "overview" || current.value.overview.accountId !== approval.accountId)
    return { step: null, notice: changed };
  const overview = current.value.overview;
  const sharedProjectId =
    command._tag === "confirm-project-link"
      ? command.sharedProjectId
      : command._tag === "correct-memory" && command.scope._tag === "project"
        ? command.scope.sharedProjectId
        : null;
  if (!matchesCheckout(overview, approval, sharedProjectId)) {
    if (approval.checkout === null) return { step: null, notice: changed };
    const next = startProjectMemory(overview, {
      kind: "remember",
      label: from.form.title,
      ...approval.checkout,
      statement:
        command._tag === "correct-memory"
          ? command.statement
          : approval.kind === "link"
            ? approval.statement
            : "",
    });
    return { step: next, notice: changed };
  }
  if (approval.kind === "link") {
    const linked = await save(command, ports, from);
    const outcome = linked.receipt?.outcome;
    if (!ports.isCurrent() || (outcome?._tag !== "applied" && outcome?._tag !== "replayed"))
      return linked;
    if (command._tag === "create-shared-project") {
      const created =
        outcome._tag === "applied"
          ? outcome.refs.find((ref) => ref._tag === "shared-project")?.sharedProjectId
          : overview.sharedProjects.find(
              (p) => p.changedAt === outcome.originalRevision && p.name === command.name,
            )?.sharedProjectId;
      if (created === undefined)
        return {
          step: null,
          notice: {
            tone: "error",
            text: msg("Project created. Reopen the memory to choose the project."),
          },
        };
      return {
        ...linked,
        step: {
          kind: "form",
          form: linkMemoryForm(
            approval,
            [{ sharedProjectId: created, name: command.name }],
            created,
          ),
          pages: [],
        },
      };
    }
    if (command._tag !== "confirm-project-link") return linked;
    const checkout = {
      ...approval.checkout,
      generation: LinkGeneration.make((command.expectedGeneration ?? 0) + 1),
    };
    return {
      ...linked,
      step: {
        kind: "form",
        form: projectLessonForm(overview, command.sharedProjectId, approval.statement, checkout),
        pages: [],
      },
    };
  }
  if (command._tag !== "correct-memory" || sharedProjectId === null)
    return { step: null, notice: changed };
  if (approval.request === null) return save(command, ports, from);
  const unchanged = command.statement === approval.request.statement;
  const decided = await save(
    {
      _tag: "decide-control-request",
      requestId: approval.request.requestId,
      decision: unchanged ? "accept" : "reject",
    },
    ports,
    from,
  );
  const outcome = decided.receipt?.outcome;
  if (
    outcome?._tag === "rejected" &&
    (outcome.reason === "stale-revision" || outcome.reason === "not-found")
  )
    return { ...decided, step: null };
  if (
    unchanged ||
    !ports.isCurrent() ||
    (outcome?._tag !== "applied" && outcome?._tag !== "replayed")
  )
    return decided;
  const retry: Step = {
    ...from,
    form: projectLessonForm(overview, sharedProjectId, command.statement, null),
  };
  return save(command, ports, retry).catch((error: unknown) => ({
    step: retry,
    notice: failure(error),
  }));
}

async function save(
  command: DirectAccountControlCommand,
  ports: FlowPorts,
  from: Step | null,
  reviewedPreviewDigest?: ContentDigest,
): Promise<Outcome> {
  const result = await ports.control(
    command,
    reviewedPreviewDigest === undefined ? undefined : { reviewedPreviewDigest },
  );
  if (result._tag === "Failure")
    return { step: from, notice: failure(squashAtomCommandFailure(result)) };
  const receipt = result.value;
  const text = receiptMessage(receipt, command);
  const outcome = receipt.outcome;
  if (outcome._tag === "batch") {
    const applied = outcome.items.filter((item) => item._tag !== "rejected").length;
    const failed = outcome.items.length - applied;
    if (failed === 0) return { step: null, notice: { tone: "success", text }, receipt };
    const stalePreview =
      applied === 0 &&
      outcome.items.some((item) => item._tag === "rejected" && item.reason === "stale-preview");
    return {
      step:
        stalePreview && from?.kind === "review"
          ? { ...from, confirm: null }
          : applied === 0
            ? from
            : null,
      notice: { tone: "error", text },
      receipt,
    };
  }
  if (outcome._tag !== "rejected")
    return { step: null, notice: { tone: "success", text }, receipt };
  return {
    step:
      outcome.reason === "stale-preview" && from?.kind === "review"
        ? { ...from, confirm: null }
        : from,
    notice: { tone: "error", text },
    receipt,
  };
}

async function clearHeld(
  intent: Extract<Intent, { readonly kind: "clear-held" }>,
  ports: FlowPorts,
  from: Step | null,
): Promise<Outcome> {
  const result = await ports.removeHeld(intent.environmentId, intent.accountId);
  return result._tag === "Failure"
    ? {
        step: from,
        notice: {
          tone: "error",
          text: msg("The held local data could not be cleared. Try again."),
        },
      }
    : {
        step: null,
        notice: {
          tone: "success",
          text: msg("Held local data cleared. Cloud history stays unchanged."),
        },
        cleared: intent.environmentId,
      };
}

async function checkEnvironment(target: CheckTarget, ports: FlowPorts): Promise<Checked> {
  const result = await ports
    .status(target.environmentId, { projectId: target.projectId, accountId: target.accountId })
    .catch(() => null);
  return result?._tag === "Success" && result.value.projectId === target.projectId
    ? { environmentId: target.environmentId, kind: "status", status: result.value }
    : {
        environmentId: target.environmentId,
        kind: "failed",
        text: mSource(msg`Could not check ${{ name: target.name }}. Try again.`),
      };
}

function uncheck(checks: EnvironmentChecks, environmentId: EnvironmentId): EnvironmentChecks {
  const statuses = new Map(checks.statuses);
  const checkedAt = new Map(checks.checkedAt);
  statuses.delete(environmentId);
  checkedAt.delete(environmentId);
  return { ...checks, statuses, checkedAt };
}
