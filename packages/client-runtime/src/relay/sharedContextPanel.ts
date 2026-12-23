import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import {
  DirectAccountControlCommand,
  InputOutcome,
  type AccountOverview,
  type AccountQuery,
  type AccountQueryResult,
  type ContentDigest,
  type ControlReceipt,
  type ControlRequest,
  type DayDreamBatchLine,
  type DayDreamPass,
  type DayDreamRun,
  type DayDreamRunId,
  type DeletionScope,
  type ExposureTarget,
  type ImportGrantId,
  type ImportPreviewId,
  type PassOutcomeCounts,
  type PassState,
  type ProviderRootGrant,
  type ProjectLink,
  type RecordRef,
  type RecordScope,
  type RunState,
  type SharedProject,
  type SharedProjectId,
  type SharedRecord,
  type SourceClass,
  type WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { mSource, msg, part, plural as gtPlural } from "gt-i18n";
import type { ProjectApproval } from "./sharedContextPage/projectMemory.ts";
import type { RowAction, Status } from "./sharedContextPage/model.ts";
import { topicLabel } from "./sharedContextPage/vocabulary.ts";
import {
  DEFAULT_SHARED_CONTEXT_LIMIT_BYTES,
  type SharedContextAccountData,
} from "./sharedContextState.ts";

export interface PanelChoice {
  readonly value: string;
  readonly label: string;
}
export interface PanelField {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly kind: "text" | "multiline" | "number" | "time" | "choice";
  readonly choices?: ReadonlyArray<PanelChoice>;
  readonly required?: boolean;
}
export interface PanelForm {
  readonly projectMemory?: ProjectApproval;
  readonly key?: string;
  readonly title: string;
  readonly description: string;
  readonly submitLabel: string;
  readonly fields: ReadonlyArray<PanelField>;
  readonly confirm?: (values: Readonly<Record<string, string>>) => string | null;
  readonly command: (values: Readonly<Record<string, string>>) => unknown;
}
export type ReviewedRequest = ControlRequest & { readonly change: string };
export type PanelAction =
  | {
      readonly kind: "control";
      readonly label: string;
      readonly command: DirectAccountControlCommand;
      readonly confirmation?: string;
      readonly destructive?: boolean;
      readonly reviewedPreviewDigest?: ContentDigest;
    }
  | { readonly kind: "form"; readonly label: string; readonly form: PanelForm }
  | { readonly kind: "forget"; readonly label: string; readonly record: RecordRef }
  | {
      readonly kind: "forget-batch";
      readonly label: string;
      readonly records: ReadonlyArray<RecordRef>;
    }
  | { readonly kind: "delete"; readonly label: string; readonly scope: DeletionScope }
  | {
      readonly kind: "query";
      readonly label: string;
      readonly query: AccountQuery;
      readonly request?: ReviewedRequest;
    }
  | { readonly kind: "scan"; readonly label: string; readonly root: ProviderRootGrant }
  | {
      readonly kind: "work-scope";
      readonly label: string;
      readonly link: ProjectLink;
      readonly after: WorkScopeId | null;
    }
  | {
      readonly kind: "retry-import";
      readonly label: string;
      readonly environmentId: EnvironmentId;
      readonly previewId: ImportPreviewId;
      readonly importGrantId: ImportGrantId;
    };
export interface PanelContext {
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly localProjectId: ProjectId;
    readonly name: string;
    readonly path?: string;
  }>;
}

export function initialValues(form: PanelForm): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const item of form.fields) values[item.name] = item.value;
  return values;
}

export class SharedContextFormError extends Schema.TaggedError<SharedContextFormError>()(
  "SharedContextFormError",
  { message: Schema.String },
) {}

const decodeControl = Schema.decodeUnknownResult(DirectAccountControlCommand, {
  onExcessProperty: "error",
});
export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const mib = 1_048_576;
export const formatMib = (bytes: number) => String(Math.round((bytes / mib) * 10) / 10);
export const field = (
  name: string,
  label: string,
  value = "",
  kind: PanelField["kind"] = "text",
): PanelField => ({ name, label, value, kind, required: true });
export const choice = (
  name: string,
  label: string,
  choices: ReadonlyArray<PanelChoice>,
  value = "",
): PanelField => ({ ...field(name, label, value, "choice"), choices });
export const control = (
  label: string,
  command: DirectAccountControlCommand,
  confirmation?: string,
  destructive = false,
  reviewedPreviewDigest?: ContentDigest,
): PanelAction => ({
  kind: "control",
  label,
  command,
  ...(confirmation === undefined ? {} : { confirmation }),
  destructive,
  ...(reviewedPreviewDigest === undefined ? {} : { reviewedPreviewDigest }),
});
export const confirmed = (
  action: Extract<PanelAction, { readonly kind: "control" }>,
): PanelAction =>
  control(
    action.label,
    action.command,
    undefined,
    action.destructive ?? false,
    action.reviewedPreviewDigest,
  );

export const buildControl = (form: PanelForm, values: Readonly<Record<string, string>>) => {
  for (const item of form.fields) {
    const value = values[item.name]?.trim() ?? "";
    if (item.required && value === "")
      return Result.fail(new SharedContextFormError({ message: `${item.label} is required.` }));
    if (
      item.kind === "choice" &&
      value !== "" &&
      !item.choices?.some((option) => option.value === value)
    )
      return Result.fail(
        new SharedContextFormError({ message: `Choose ${item.label.toLowerCase()} again.` }),
      );
  }
  return decodeControl(form.command(values)).pipe(
    Result.mapError(
      () => new SharedContextFormError({ message: "Check the fields and try again." }),
    ),
  );
};

export const capacityForm = (
  limitBytes = DEFAULT_SHARED_CONTEXT_LIMIT_BYTES,
  enabled = false,
): PanelForm => ({
  title: enabled ? msg("Archive limit") : msg("Turn on shared context"),
  description: msg(
    "History stays until you delete it. Reaching the limit pauses uploads without removing existing history.",
  ),
  submitLabel: enabled ? msg("Save limit") : msg("Turn on with this limit"),
  fields: [field("limit", "Archive limit in MB", formatMib(limitBytes), "number")],
  command: (values) => ({
    _tag: enabled ? "set-storage-limit" : "enable-shared-context",
    limitBytes: Math.round(Number(values.limit?.replace(",", ".")) * mib),
  }),
});

export const renameProjectForm = (project: SharedProject): PanelForm => ({
  title: msg("Rename shared project"),
  description: msg(
    "Renaming updates this shared project across your devices. Project links and saved history stay as they are.",
  ),
  submitLabel: msg("Rename project"),
  fields: [field("name", "Name", project.name)],
  command: (values) => ({
    _tag: "rename-shared-project",
    sharedProjectId: project.sharedProjectId,
    name: values.name,
    expectedChangedAt: project.changedAt,
  }),
});

export function receiptMessage(
  receipt: ControlReceipt,
  command?: Pick<DirectAccountControlCommand, "_tag">,
): string {
  switch (receipt.outcome._tag) {
    case "applied":
      return msg("Saved.");
    case "replayed":
      return msg("This change was already saved.");
    case "deletion-accepted":
      return msg("Deleted.");
    case "run-joined":
      return msg("Day dream run requested. Its state appears under Day dream.");
    case "rejected": {
      if (command?._tag === "set-thread-capture" && receipt.outcome.reason === "capacity") {
        return msg(
          "You can exclude up to 500 threads from shared context. Re-enable another thread first.",
        );
      }
      if (command?._tag === "batch-control" && receipt.outcome.reason === "not-enabled") {
        return msg(
          "Batch actions are not available on this relay yet. Use single-item actions instead.",
        );
      }
      const reasons = {
        capacity: "The archive has reached its limit. Increase the limit or delete history.",
        "not-enabled": "Turn on shared context first.",
        "not-found": "This item is no longer available. Refresh and try again.",
        "stale-preview": "This preview changed. Review a new preview before you confirm.",
        "stale-revision": "This item changed. Refresh and review it again.",
        "proposal-superseded":
          "The accepted plan changed after this proposal was made. Refresh to see the current plan.",
        "link-conflict": "This project link changed. Refresh and choose the link again.",
        "unknown-environment": "Link this environment to your account first.",
        "unqualified-profile": "Day dream could not turn on. Refresh and try again.",
        "invalid-schedule": "Check the local time and time zone.",
        "root-not-granted": "Approve this import folder before continuing.",
        "idempotency-conflict": "This request changed. Refresh and submit the change again.",
        "requires-reviewed-digest": "Review this request on its own before you approve it.",
      } satisfies Record<typeof receipt.outcome.reason, string>;
      return reasons[receipt.outcome.reason];
    }
    case "batch": {
      const applied = receipt.outcome.items.filter((item) => item._tag !== "rejected").length;
      const failed = receipt.outcome.items.length - applied;
      if (failed === 0)
        return mSource(
          msg`Saved ${gtPlural(
            { count: applied },
            {
              one: part`${{ count: applied }} item`,
              other: part`${{ count: applied }} items`,
            },
          )}.`,
        );
      if (applied === 0) {
        const first = receipt.outcome.items.find((item) => item._tag === "rejected");
        if (first?._tag === "rejected") {
          return receiptMessage({ ...receipt, outcome: first }, command);
        }
        return msg("No items were saved. Refresh and try again.");
      }
      return mSource(
        msg`Saved ${{ applied }} of ${{ total: receipt.outcome.items.length }} items. ${{ failed }} needed attention.`,
      );
    }
    default: {
      const unhandled: never = receipt.outcome;
      return unhandled;
    }
  }
}

export function currentWorkSelection(data: SharedContextAccountData, link: ProjectLink) {
  return (
    data.overview.controls.workScopeSelections?.find(
      (item) =>
        item.environmentId === link.environmentId &&
        item.localProjectId === link.localProjectId &&
        item.sharedProjectId === link.sharedProjectId &&
        item.linkGeneration === link.generation,
    ) ?? null
  );
}

export function workScopeQuery(
  action: Extract<PanelAction, { readonly kind: "work-scope" }>,
): Extract<AccountQuery, { readonly _tag: "work-scopes" }> {
  return {
    _tag: "work-scopes",
    environmentId: action.link.environmentId,
    localProjectId: action.link.localProjectId,
    expectedGeneration: action.link.generation,
    after: action.after,
    limit: 50,
  };
}

export function workScopePage(
  data: SharedContextAccountData,
  action: Extract<PanelAction, { readonly kind: "work-scope" }>,
  response: AccountQueryResult,
) {
  const link = action.link;
  if (
    response._tag !== "work-scopes" ||
    response.link.state !== "active" ||
    response.link.environmentId !== link.environmentId ||
    response.link.localProjectId !== link.localProjectId ||
    response.link.sharedProjectId !== link.sharedProjectId ||
    response.link.generation !== link.generation ||
    response.scopes.some((scope) => scope.sharedProjectId !== link.sharedProjectId) ||
    new Set(response.scopes.map((scope) => scope.workScopeId)).size !== response.scopes.length
  )
    return Result.fail(
      new SharedContextFormError({
        message: "Topic choices changed. Refresh the project link and try again.",
      }),
    );
  const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
  const kept =
    selected === null || response.scopes.some((scope) => scope.workScopeId === selected)
      ? null
      : selected;
  const ids = [...(kept === null ? [] : [kept]), ...response.scopes.map((s) => s.workScopeId)];
  const choices = [
    { value: "null", label: msg("Automatic (matches branch)") },
    ...(kept === null
      ? []
      : [
          {
            value: json(kept),
            label: mSource(
              msg`Current: ${{ topic: topicLabel(data, kept) ?? msg("a chosen topic") }}`,
            ),
          },
        ]),
    ...response.scopes.map((scope) => ({
      value: json(scope.workScopeId),
      label: `${scope.label}${scope.branch === null ? " · no branch" : ` · ${scope.branch}`}`,
    })),
  ];
  const form = {
    key: json([
      link.environmentId,
      link.localProjectId,
      link.generation,
      action.after,
      response.scopes,
    ]),
    title: msg("Choose topic"),
    description: msg(
      "This topic applies only to this checkout. Automatic uses a topic only when exactly one topic matches the branch. Otherwise agents get project context.",
    ),
    submitLabel: msg("Save topic"),
    fields: [choice("workScope", "Topic", choices, json(selected))],
    command: (values) => ({
      _tag: "set-work-scope",
      environmentId: link.environmentId,
      localProjectId: link.localProjectId,
      expectedGeneration: link.generation,
      workScopeId:
        values.workScope === "null" ? null : ids.find((id) => json(id) === values.workScope),
    }),
  } satisfies PanelForm;
  const pages: ReadonlyArray<PanelAction> = [
    ...(action.after === null
      ? []
      : [{ ...action, label: msg("First page of topics"), after: null }]),
    ...(response.next === null
      ? []
      : [{ ...action, label: msg("Next page of topics"), after: response.next }]),
  ];
  return Result.succeed({ form, pages });
}

const OUTCOMES = {
  processed: "Processed",
  failed: "Failed",
  ineligible: "Skipped",
  cancelled: "Cancelled",
} satisfies Record<InputOutcome["outcome"], string>;

const OUTCOME_REASONS = {
  "generation-failed": "the model call failed",
  deleted: "its history was deleted",
  suppressed: "it was forgotten",
  disabled: "day dream was turned off",
  "link-revoked": "its project was unlinked",
  "stale-revision": "it changed or was already in this run",
  unavailable: "it was not available",
  budget: "the run reached its size limit",
  "runtime-origin": "it is guidance from CoCode itself",
  "echo-origin": "it repeats shared context",
  "invalid-output": "the model output was not valid",
  timeout: "the model took too long",
  "output-too-large": "the model output was too large",
} satisfies Record<NonNullable<InputOutcome["reason"]>, string>;

const SOURCE_CLASSES = {
  "owner-input": "Your message",
  guest: "A guest message",
  "agent-sender": "A message from another agent",
  "scheduled-task": "A scheduled task prompt",
  webhook: "A webhook message",
  "provider-subagent": "A subagent message",
  "agent-output": "Agent output",
  "repository-observation": "A repository file",
  "fetched-external": "Fetched web content",
  "imported-artifact": "An imported file",
  "runtime-guidance": "Guidance from CoCode",
  echo: "A copy of shared context",
  unknown: "Unknown source",
} satisfies Record<SourceClass, string>;

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const OUTCOME_WORDS = {
  processed: "processed",
  failed: "failed",
  ineligible: "skipped",
  cancelled: "cancelled",
} satisfies Record<InputOutcome["outcome"], string>;

const outcomeCount = (run: DayDreamRun, outcome: InputOutcome["outcome"]) =>
  run.inputOutcomes?.filter((item) => item.outcome === outcome).length ?? 0;

export const runCounts = (run: DayDreamRun): PassOutcomeCounts =>
  run.outcomeCounts ?? {
    processed: outcomeCount(run, "processed"),
    failed: outcomeCount(run, "failed"),
    ineligible: outcomeCount(run, "ineligible"),
    cancelled: outcomeCount(run, "cancelled"),
  };

export function outcomeText(counts: PassOutcomeCounts, inputCount: number): string {
  const parts = InputOutcome.fields.outcome.literals.flatMap((outcome) =>
    counts[outcome] === 0 ? [] : [`${counts[outcome]} ${OUTCOME_WORDS[outcome]}`],
  );
  return parts.length === 0 ? plural(inputCount, "input", "inputs") : parts.join(", ");
}

export const dayDreamWaitsFor = (links: ReadonlyArray<ProjectLink>) =>
  links.some((link) => link.state === "active")
    ? "an online environment with a ready model"
    : "a linked project";

type ClaimedState = Extract<RunState, { readonly _tag: "claimed" }>;

const leaseLive = (state: ClaimedState, readAt: string | undefined) =>
  readAt === undefined || Date.parse(state.leaseExpiresAt) > Date.parse(readAt);

const runningOn = (state: ClaimedState, environment?: (id: EnvironmentId) => string): Status => ({
  label:
    environment === undefined
      ? msg("Running")
      : mSource(msg`Running on ${{ environment: environment(state.environmentId) }}`),
  tone: "info",
});

function stateStatus(
  state: RunState,
  counts: PassOutcomeCounts,
  overview: Pick<AccountOverview, "readAt" | "links">,
  environment?: (id: EnvironmentId) => string,
): Status {
  switch (state._tag) {
    case "pending":
      return {
        label: {
          "routine-disabled": "Waiting: day dream is off",
          "no-eligible-environment": `Waiting for ${dayDreamWaitsFor(overview.links)}`,
          "recovery-hold": "Waiting for account recovery checks",
        }[state.reason],
        tone: "warning",
      };
    case "claimed":
      return leaseLive(state, overview.readAt)
        ? runningOn(state, environment)
        : { label: msg("Waiting to be picked up again"), tone: "warning" };
    case "published":
      return counts.failed === 0
        ? { label: msg("Completed"), tone: "success" }
        : counts.processed === 0
          ? { label: msg("Failed"), tone: "error" }
          : { label: msg("Completed with failures"), tone: "warning" };
    case "cancelled":
      return { label: msg("Cancelled"), tone: "neutral" };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export const runStatus = (
  run: DayDreamRun,
  overview: Pick<AccountOverview, "readAt" | "links">,
  environment?: (id: EnvironmentId) => string,
): Status => stateStatus(run.state, runCounts(run), overview, environment);

const QUEUED: Status = { label: msg("Queued"), tone: "info" };

export const liveBatch = (pass: DayDreamPass, readAt: string | undefined) => {
  const state = pass.openBatch?.state;
  return state?._tag === "claimed" && leaseLive(state, readAt) ? state : null;
};

export const PASS_STOPPED = {
  "no-progress": "Its last batch processed nothing.",
  replaced: "The next night's pass replaced it.",
} satisfies Record<Extract<PassState, { readonly _tag: "stopped" }>["reason"], string>;

export function passStatus(
  pass: DayDreamPass,
  readAt: string | undefined,
  environment?: (id: EnvironmentId) => string,
): Status {
  const state = pass.state;
  switch (state._tag) {
    case "running": {
      const live = liveBatch(pass, readAt);
      return live === null ? QUEUED : runningOn(live, environment);
    }
    case "done":
      return pass.outcomes.failed === 0
        ? { label: msg("Completed"), tone: "success" }
        : { label: msg("Completed with failures"), tone: "warning" };
    case "stopped":
      return {
        label: msg("Stopped"),
        tone: state.reason === "no-progress" ? "warning" : "neutral",
      };
    case "cancelled":
      return { label: msg("Cancelled"), tone: "neutral" };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export function passProgress(pass: DayDreamPass): string {
  const counts = pass.outcomes;
  const settled = InputOutcome.fields.outcome.literals.flatMap((outcome) =>
    outcome === "processed" || counts[outcome] === 0
      ? []
      : [`${counts[outcome]} ${OUTCOME_WORDS[outcome]}`],
  );
  return `${[`${counts.processed} of ${pass.total} processed`, ...settled].join(", ")} · ${plural(pass.batches, "batch", "batches")}`;
}

export function progressText(
  progress: Extract<SharedRecord["body"], { readonly _tag: "progress" }>,
  records: ReadonlyArray<SharedRecord>,
): string {
  const item = records
    .flatMap((record) =>
      record.body._tag === "accepted-plan" &&
      record.body.sharedProjectId === progress.sharedProjectId
        ? record.body.items
        : [],
    )
    .find((candidate) => candidate.key === progress.planItemKey);
  return `${item?.text ?? `Plan item ${progress.planItemKey}`}: ${progress.state === "done" ? "Done" : "In progress"}`;
}

export { topicLabel };

export function recordScopeName(
  scope: RecordScope,
  project: (id: SharedProjectId) => string,
  topic: (id: WorkScopeId) => string | null,
): string {
  switch (scope._tag) {
    case "personal":
      return msg("Personal");
    case "project":
      return project(scope.sharedProjectId);
    case "work":
      return `${project(scope.sharedProjectId)} · ${topic(scope.workScopeId) ?? "a topic"}`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

export interface BatchLine {
  readonly key: DayDreamRunId;
  readonly title: string;
  readonly status: Status;
  readonly detail: string;
  readonly open: RowAction;
}

interface Preview {
  readonly title: string;
  readonly text: string;
  readonly confirm: PanelAction | null;
  readonly lines: ReadonlyArray<BatchLine>;
}

export function previewResult(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  request?: ReviewedRequest,
  known: ReadonlyArray<SharedRecord> = data.records,
): Preview {
  const preview = accountPreview(result, data, known);
  if (request === undefined) return preview;
  const text = `Requested: ${request.change}.\n\n${preview.text}`;
  const command = request.command;
  const sameRef = (left: RecordRef, right: RecordRef) =>
    left.recordId === right.recordId && left.revision === right.revision;
  const supportsReviewedDigest = data.overview.capabilities?.reviewedPreviewDigest === true;
  let current = false;
  let staleOnLegacyRelay = false;
  let reviewedPreviewDigest: ContentDigest | undefined;
  switch (command._tag) {
    case "delete-scope":
      if (
        result._tag === "deletion-preview" &&
        deletionIdentity(result.preview.scope) === deletionIdentity(command.scope)
      ) {
        if (result.preview.digest === command.previewDigest || supportsReviewedDigest) {
          current = true;
          if (supportsReviewedDigest) reviewedPreviewDigest = result.preview.digest;
        } else {
          staleOnLegacyRelay = true;
        }
      }
      break;
    case "forget-memory":
      if (result._tag === "forget-preview" && sameRef(result.preview.record, command.record)) {
        if (result.preview.digest === command.previewDigest || supportsReviewedDigest) {
          current = true;
          if (supportsReviewedDigest) reviewedPreviewDigest = result.preview.digest;
        } else {
          staleOnLegacyRelay = true;
        }
      }
      break;
    case "decide-proposal":
      current =
        result._tag === "record" &&
        sameRef(result.record, command.proposal) &&
        result.record.body._tag === "plan-proposal" &&
        result.record.body.sharedProjectId === command.sharedProjectId;
      break;
    case "resolve-review":
      current =
        result._tag === "record" &&
        sameRef(result.record, command.reviewItem) &&
        result.record.body._tag === "review-item";
      break;
    case "correct-memory":
      current =
        result._tag === "record" &&
        command.supersedes !== null &&
        sameRef(result.record, command.supersedes);
      break;
    default:
      break;
  }
  if (!current || request.state !== "pending")
    return {
      ...preview,
      text: staleOnLegacyRelay
        ? mSource(
            msg`${{ text }}\n\nThis preview changed since the request was created, and this relay cannot approve it against the new preview. Reject this request or update CoCode Connect, then review a new request.`,
          )
        : mSource(msg`${{ text }}\n\nThis request changed. Reject it or review a new request.`),
      confirm: null,
    };
  return {
    ...preview,
    text,
    confirm: control(
      `Approve: ${request.change}`,
      { _tag: "decide-control-request", requestId: request.requestId, decision: "accept" },
      undefined,
      command._tag === "delete-scope" || command._tag === "forget-memory",
      reviewedPreviewDigest,
    ),
  };
}

function deletionIdentity(scope: DeletionScope): string {
  switch (scope._tag) {
    case "source-units":
      return json([scope._tag, [...scope.sourceUnitIds].sort()]);
    case "thread-history":
      return json([scope._tag, scope.environmentId, scope.threadId, scope.throughUnit]);
    case "record":
      return json([scope._tag, scope.recordId]);
    case "shared-project":
      return json([scope._tag, scope.sharedProjectId]);
    case "account-archive":
      return scope._tag;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

function batchLines(
  batches: ReadonlyArray<DayDreamBatchLine>,
  overview: Pick<AccountOverview, "readAt" | "links">,
): ReadonlyArray<BatchLine> {
  return batches.map((batch, index) => {
    const title = `Batch ${batches.length - index}`;
    return {
      key: batch.runId,
      title,
      status:
        batch.state._tag === "pending"
          ? QUEUED
          : stateStatus(batch.state, batch.outcomes, overview),
      detail: outcomeText(batch.outcomes, batch.inputCount),
      open: {
        name: `Input outcomes: ${title}`,
        intent: {
          kind: "query",
          label: msg("Input outcomes"),
          query: { _tag: "run", runId: batch.runId },
        },
      },
    };
  });
}

const NO_LINES: ReadonlyArray<BatchLine> = [];

const outcomeReason = (outcome: InputOutcome) =>
  outcome.detail === "too-large"
    ? ", because it is larger than 64 KB"
    : outcome.reason === undefined
      ? ""
      : `, because ${OUTCOME_REASONS[outcome.reason]}`;

function accountPreview(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  known: ReadonlyArray<SharedRecord>,
): Preview {
  const find = (record: RecordRef) =>
    known.find((candidate) => candidate.recordId === record.recordId);
  const project = (id: SharedProjectId) =>
    data.overview.sharedProjects.find((item) => item.sharedProjectId === id)?.name ??
    "Shared project";
  const recordName = (record: RecordRef) => {
    const item = find(record);
    return item?.body._tag === "memory"
      ? item.body.claim
      : item?.body._tag === "correction"
        ? item.body.statement
        : item?.body._tag === "plan-proposal" || item?.body._tag === "accepted-plan"
          ? item.body.items.map((row) => row.text).join("\n")
          : item?.body._tag === "working-snapshot"
            ? mSource(
                msg`Work snapshot · ${{ project: project(item.body.workScope.sharedProjectId) }}`,
              )
            : item?.body._tag === "progress"
              ? mSource(msg`Progress · ${{ project: project(item.body.sharedProjectId) }}`)
              : item?.body._tag === "review-item"
                ? mSource(msg`Suggestion: ${{ candidate: item.body.candidate }}`)
                : msg("Related shared record");
  };
  const count = (value: number, one: string, many: string) =>
    `${value} ${value === 1 ? one : many}`;
  switch (result._tag) {
    case "forget-batch-preview": {
      const selectedCount = result.preview.records.length;
      return {
        title: mSource(msg`Forget ${{ count: count(selectedCount, "memory", "memories") }}?`),
        text: [
          ...result.preview.records.slice(0, 5).map((record) => recordName(record)),
          ...(selectedCount > 5 ? [`+${selectedCount - 5} more`] : []),
          "",
          result.preview.units.length === 0
            ? "These memories stop being used in briefs and day dream."
            : `These memories and ${count(result.preview.units.length, "evidence item", "evidence items")} stop being used in briefs and day dream.`,
          ...result.preview.collateral.map(
            (item) =>
              `${recordName(item.record)}: ${item.outcome === "keeps-other-support" ? "Kept, has other evidence" : "Stays, with no evidence left"}`,
          ),
        ].join("\n"),
        confirm: control(
          `Forget ${count(selectedCount, "memory", "memories")}`,
          {
            _tag: "batch-control",
            items: [
              {
                _tag: "forget-memories",
                records: result.preview.records,
                previewDigest: result.preview.digest,
              },
            ],
          },
          undefined,
          true,
        ),
        lines: NO_LINES,
      };
    }
    case "forget-preview": {
      const memory = find(result.preview.record)?.body;
      return {
        title: msg("Forget this memory?"),
        text: [
          recordName(result.preview.record),
          ...(memory?._tag === "memory"
            ? [
                `Applies to: ${recordScopeName(memory.scope, project, (id) => topicLabel(data, id))}`,
              ]
            : []),
          "",
          result.preview.units.length === 0
            ? "This memory stops being used in briefs and day dream."
            : `This memory and ${count(result.preview.units.length, "evidence item", "evidence items")} stop being used in briefs and day dream.`,
          ...result.preview.collateral.map(
            (item) =>
              `${recordName(item.record)}: ${item.outcome === "keeps-other-support" ? "Kept, has other evidence" : "Stays, with no evidence left"}`,
          ),
        ].join("\n"),
        confirm: control(
          "Forget memory",
          {
            _tag: "forget-memory",
            record: result.preview.record,
            previewDigest: result.preview.digest,
          },
          undefined,
          true,
        ),
        lines: NO_LINES,
      };
    }
    case "deletion-preview": {
      const scope = result.preview.scope;
      const units = result.preview.unitCount;
      const target = scope._tag === "record" ? scope.recordId : null;
      return {
        title: target === null ? msg("Delete this shared history?") : msg("Delete this record?"),
        text: [
          target === null
            ? `${count(units, "captured item", "captured items")} will be removed.`
            : `Deletes this record${units === 0 ? "" : ` and ${count(units, "captured copy", "captured copies")} that agents received`}.`,
          ...(scope._tag === "shared-project"
            ? [
                `The shared project ${project(scope.sharedProjectId)} is removed. Its linked checkouts are unlinked, and their capture stops.`,
              ]
            : scope._tag === "account-archive"
              ? [
                  "Capture, project links and sharing stay as they are, so new work uploads again. Pause capture and unlink projects to stop it.",
                ]
              : []),
          ...result.preview.derived.map(
            (item) =>
              `${recordName(item.record)}: ${item.record.recordId === target ? "Deleted" : item.outcome === "invalidated" ? "Deleted, no evidence left" : "Kept, has other evidence"}`,
          ),
          "",
          "This does not delete local provider history.",
        ].join("\n"),
        confirm: control(
          "Delete shared history",
          {
            _tag: "delete-scope",
            scope: result.preview.scope,
            previewDigest: result.preview.digest,
          },
          undefined,
          true,
        ),
        lines: NO_LINES,
      };
    }
    case "source":
      return {
        title: msg("Source evidence"),
        text: `${SOURCE_CLASSES[result.source.manifest.sourceClass]}\n${result.source.maskedText}`,
        confirm: null,
        lines: NO_LINES,
      };
    case "record": {
      const body = result.record.body;
      const text =
        body._tag === "memory"
          ? body.claim
          : body._tag === "correction"
            ? body.statement
            : body._tag === "accepted-plan" || body._tag === "plan-proposal"
              ? body.items.map((item) => item.text).join("\n")
              : body._tag === "working-snapshot"
                ? body.summary
                : body._tag === "review-item"
                  ? body.candidate
                  : progressText(body, data.records);
      return { title: msg("Shared record"), text, confirm: null, lines: NO_LINES };
    }
    case "run":
      return {
        title: msg("Day dream input outcomes"),
        text: `${runStatus(result.run, data.overview).label}\n${result.run.inputOutcomes === undefined ? "Per-input details are not available yet." : result.run.inputOutcomes.map((outcome, index) => `Input ${index + 1}: ${OUTCOMES[outcome.outcome]}${outcomeReason(outcome)}.`).join("\n")}`,
        confirm: null,
        lines: NO_LINES,
      };
    case "pass": {
      const pass = result.pass;
      return {
        title: msg("Day dream batches"),
        text: [
          passStatus(pass, data.overview.readAt).label,
          ...(pass.state._tag === "stopped" ? [PASS_STOPPED[pass.state.reason]] : []),
          passProgress(pass),
        ].join("\n"),
        confirm: null,
        lines: batchLines(result.batches, data.overview),
      };
    }
    case "not-found":
      return {
        title: msg("Item unavailable"),
        text: msg("This item is no longer available. Refresh and try again."),
        confirm: null,
        lines: NO_LINES,
      };
    case "not-enabled":
      return {
        title: msg("Shared context is off"),
        text: msg("Turn on shared context before you continue."),
        confirm: null,
        lines: NO_LINES,
      };
    case "overview":
    case "records":
    case "work-scopes":
    case "import-grants":
    case "suppressions":
      return {
        title: msg("Shared context"),
        text: msg("Refresh the account view to see these changes."),
        confirm: null,
        lines: NO_LINES,
      };
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

export function reviewTextPages(text: string): ReadonlyArray<string> {
  const pages: string[] = [];
  let start = 0;
  let offset = 0;
  for (const point of text) {
    if (offset - start + point.length > 8_192) {
      pages.push(text.slice(start, offset));
      start = offset;
    }
    offset += point.length;
  }
  pages.push(text.slice(start));
  return pages;
}

export function exposureKey(target: ExposureTarget): string {
  switch (target._tag) {
    case "thread":
      return json([target._tag, target.environmentId, target.threadId]);
    case "scheduled-task":
      return json([target._tag, target.environmentId, target.scheduledTaskId]);
    default: {
      const unhandled: never = target;
      return unhandled;
    }
  }
}
