import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import {
  UserControlCommand,
  type AccountOverview,
  type AccountQuery,
  type AccountQueryResult,
  type ControlReceipt,
  type ControlRequest,
  type DayDreamRun,
  type DeletionScope,
  type ExposureTarget,
  type ImportGrantId,
  type ImportPreviewId,
  type InputOutcome,
  type ProviderRootGrant,
  type ProjectLink,
  type RecordRef,
  type RecordScope,
  type SharedProjectId,
  type SharedRecord,
  type SourceClass,
  type WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Status } from "./sharedContextPage/model.ts";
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
      readonly command: UserControlCommand;
      readonly confirmation?: string;
      readonly destructive?: boolean;
    }
  | { readonly kind: "form"; readonly label: string; readonly form: PanelForm }
  | { readonly kind: "forget"; readonly label: string; readonly record: RecordRef }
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

const decodeControl = Schema.decodeUnknownResult(UserControlCommand, { onExcessProperty: "error" });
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
  command: UserControlCommand,
  confirmation?: string,
  destructive = false,
): PanelAction => ({
  kind: "control",
  label,
  command,
  ...(confirmation === undefined ? {} : { confirmation }),
  destructive,
});
export const confirmed = (
  action: Extract<PanelAction, { readonly kind: "control" }>,
): PanelAction => control(action.label, action.command, undefined, action.destructive ?? false);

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
  title: enabled ? "Archive limit" : "Turn on shared context",
  description:
    "History stays until you delete it. Reaching the limit pauses uploads without removing existing history.",
  submitLabel: enabled ? "Save limit" : "Turn on with this limit",
  fields: [field("limit", "Archive limit in MB", formatMib(limitBytes), "number")],
  command: (values) => ({
    _tag: enabled ? "set-storage-limit" : "enable-shared-context",
    limitBytes: Math.round(Number(values.limit?.replace(",", ".")) * mib),
  }),
});

export function receiptMessage(receipt: ControlReceipt): string {
  switch (receipt.outcome._tag) {
    case "applied":
      return "Saved.";
    case "replayed":
      return "This change was already saved.";
    case "deletion-accepted":
      return "Deleted.";
    case "run-joined":
      return "Day dream run requested. Its state appears under Day dream.";
    case "rejected": {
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
      } satisfies Record<typeof receipt.outcome.reason, string>;
      return reasons[receipt.outcome.reason];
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
        message: "Task choices changed. Refresh the project link and try again.",
      }),
    );
  const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
  const kept =
    selected === null || response.scopes.some((scope) => scope.workScopeId === selected)
      ? null
      : selected;
  const ids = [...(kept === null ? [] : [kept]), ...response.scopes.map((s) => s.workScopeId)];
  const choices = [
    { value: "null", label: "Automatic (matches branch)" },
    ...(kept === null
      ? []
      : [{ value: json(kept), label: `Current: ${taskLabel(data, kept) ?? "a chosen task"}` }]),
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
    title: "Choose task",
    description:
      "This task applies only to this checkout. Automatic uses a task only when exactly one task matches the branch. Otherwise agents get project context.",
    submitLabel: "Save task",
    fields: [choice("workScope", "Task", choices, json(selected))],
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
    ...(action.after === null ? [] : [{ ...action, label: "First page of tasks", after: null }]),
    ...(response.next === null
      ? []
      : [{ ...action, label: "Next page of tasks", after: response.next }]),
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

export const outcomeCount = (run: DayDreamRun, outcome: InputOutcome["outcome"]) =>
  run.inputOutcomes?.filter((item) => item.outcome === outcome).length ?? 0;

export const dayDreamWaitsFor = (links: ReadonlyArray<ProjectLink>) =>
  links.some((link) => link.state === "active")
    ? "an online environment with a ready model"
    : "a linked project";

export function runStatus(
  run: DayDreamRun,
  overview: Pick<AccountOverview, "readAt" | "links">,
  environment?: (id: EnvironmentId) => string,
): Status {
  const state = run.state;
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
      return overview.readAt !== undefined &&
        Date.parse(state.leaseExpiresAt) <= Date.parse(overview.readAt)
        ? { label: "Waiting to be picked up again", tone: "warning" }
        : {
            label:
              environment === undefined
                ? "Running"
                : `Running on ${environment(state.environmentId)}`,
            tone: "info",
          };
    case "published":
      return outcomeCount(run, "failed") === 0
        ? { label: "Completed", tone: "success" }
        : outcomeCount(run, "processed") === 0
          ? { label: "Failed", tone: "error" }
          : { label: "Completed with failures", tone: "warning" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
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

export function taskLabel(data: SharedContextAccountData, id: WorkScopeId): string | null {
  const chosen = data.overview.controls.workScopeSelections?.find(
    (item) => item.workScopeId === id && item.label !== undefined,
  )?.label;
  if (chosen !== undefined) return chosen;
  for (const record of data.records)
    if (record.body._tag === "working-snapshot" && record.body.workScope.workScopeId === id)
      return record.body.workScope.label;
  return null;
}

export function recordScopeName(
  scope: RecordScope,
  project: (id: SharedProjectId) => string,
  task: (id: WorkScopeId) => string | null,
): string {
  switch (scope._tag) {
    case "personal":
      return "Personal";
    case "project":
      return project(scope.sharedProjectId);
    case "work":
      return `${project(scope.sharedProjectId)} · ${task(scope.workScopeId) ?? "a task"}`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

export function previewResult(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  request?: ReviewedRequest,
  known: ReadonlyArray<SharedRecord> = data.records,
): { readonly title: string; readonly text: string; readonly confirm: PanelAction | null } {
  const preview = accountPreview(result, data, known);
  if (request === undefined) return preview;
  const text = `Requested: ${request.change}.\n\n${preview.text}`;
  const command = request.command;
  const sameRef = (left: RecordRef, right: RecordRef) =>
    left.recordId === right.recordId && left.revision === right.revision;
  let current = false;
  switch (command._tag) {
    case "delete-scope":
      current =
        result._tag === "deletion-preview" &&
        result.preview.digest === command.previewDigest &&
        deletionIdentity(result.preview.scope) === deletionIdentity(command.scope);
      break;
    case "forget-memory":
      current =
        result._tag === "forget-preview" &&
        result.preview.digest === command.previewDigest &&
        sameRef(result.preview.record, command.record);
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
      text: `${text}\n\nThis request changed. Reject it or review a new request.`,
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

function accountPreview(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  known: ReadonlyArray<SharedRecord>,
): { readonly title: string; readonly text: string; readonly confirm: PanelAction | null } {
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
            ? `Work snapshot · ${project(item.body.workScope.sharedProjectId)}`
            : item?.body._tag === "progress"
              ? `Progress · ${project(item.body.sharedProjectId)}`
              : item?.body._tag === "review-item"
                ? `Suggestion: ${item.body.candidate}`
                : "Related shared record";
  };
  const count = (value: number, one: string, many: string) =>
    `${value} ${value === 1 ? one : many}`;
  switch (result._tag) {
    case "forget-preview": {
      const memory = find(result.preview.record)?.body;
      return {
        title: "Forget this memory?",
        text: [
          recordName(result.preview.record),
          ...(memory?._tag === "memory"
            ? [`Applies to: ${recordScopeName(memory.scope, project, (id) => taskLabel(data, id))}`]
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
      };
    }
    case "deletion-preview": {
      const scope = result.preview.scope;
      const units = result.preview.unitCount;
      const target = scope._tag === "record" ? scope.recordId : null;
      return {
        title: target === null ? "Delete this shared history?" : "Delete this record?",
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
      };
    }
    case "source":
      return {
        title: "Source evidence",
        text: `${SOURCE_CLASSES[result.source.manifest.sourceClass]}\n${result.source.maskedText}`,
        confirm: null,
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
      return { title: "Shared record", text, confirm: null };
    }
    case "run":
      return {
        title: "Day dream input outcomes",
        text: `${runStatus(result.run, data.overview).label}\n${result.run.inputOutcomes === undefined ? "Per-input details are not available yet." : result.run.inputOutcomes.map((outcome, index) => `Input ${index + 1}: ${OUTCOMES[outcome.outcome]}${outcome.reason === undefined ? "" : `, because ${OUTCOME_REASONS[outcome.reason]}`}.`).join("\n")}`,
        confirm: null,
      };
    case "not-found":
      return {
        title: "Item unavailable",
        text: "This item is no longer available. Refresh and try again.",
        confirm: null,
      };
    case "not-enabled":
      return {
        title: "Shared context is off",
        text: "Turn on shared context before you continue.",
        confirm: null,
      };
    case "overview":
    case "pass":
    case "records":
    case "work-scopes":
    case "import-grants":
      return {
        title: "Shared context",
        text: "Refresh the account view to see these changes.",
        confirm: null,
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
