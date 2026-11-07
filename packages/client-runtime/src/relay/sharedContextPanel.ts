import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import {
  UserControlCommand,
  type AccountQuery,
  type AccountQueryResult,
  type ControlReceipt,
  type ControlRequest,
  type DeletionScope,
  type DistillOffer,
  type DistillProfile,
  type ExposureTarget,
  type ProviderRootGrant,
  type ProjectLink,
  type RecordRef,
  type RecordScope,
  type SharedProjectId,
  type SharedRecord,
  type WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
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
  readonly command: (values: Readonly<Record<string, string>>) => unknown;
}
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
      readonly request?: ControlRequest;
    }
  | { readonly kind: "scan"; readonly label: string; readonly root: ProviderRootGrant }
  | {
      readonly kind: "work-scope";
      readonly label: string;
      readonly link: ProjectLink;
      readonly after: WorkScopeId | null;
    };
export interface PanelRow {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly status?: string;
  readonly actions: ReadonlyArray<PanelAction>;
}
export interface PanelSection {
  readonly key: string;
  readonly title: string;
  readonly description?: string;
  readonly actions: ReadonlyArray<PanelAction>;
  readonly rows: ReadonlyArray<PanelRow>;
}
export interface PanelContext {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly name: string;
  }>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly localProjectId: ProjectId;
    readonly name: string;
    readonly path?: string;
  }>;
  readonly exposures: ReadonlyArray<{ readonly label: string; readonly target: ExposureTarget }>;
  readonly offers: ReadonlyArray<DistillOffer>;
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
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const mib = 1_048_576;
const field = (
  name: string,
  label: string,
  value = "",
  kind: PanelField["kind"] = "text",
): PanelField => ({ name, label, value, kind, required: true });
const choice = (
  name: string,
  label: string,
  choices: ReadonlyArray<PanelChoice>,
  value = "",
): PanelField => ({ ...field(name, label, value, "choice"), choices });
const control = (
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
const formAction = (label: string, form: PanelForm): PanelAction => ({ kind: "form", label, form });
const ref = (record: SharedRecord): RecordRef => ({
  recordId: record.recordId,
  revision: record.revision,
});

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
  title: enabled ? "Archive limit" : "Enable shared context",
  description:
    "History stays until you delete it. Reaching the limit pauses uploads without removing existing history.",
  submitLabel: enabled ? "Save limit" : "Enable with this limit",
  fields: [field("limit", "Archive limit in MiB", String(limitBytes / mib), "number")],
  command: (values) => ({
    _tag: enabled ? "set-storage-limit" : "enable-shared-context",
    limitBytes: Number(values.limit) * mib,
  }),
});

const correctionForm = (
  scope: RecordScope,
  statement = "",
  supersedes: RecordRef | null = null,
): PanelForm => ({
  title: supersedes === null ? "Add a correction" : "Correct this memory",
  description: "Your correction takes priority over generated suggestions in this scope.",
  submitLabel: "Save correction",
  fields: [field("statement", "Correction", statement, "multiline")],
  command: (values) => ({ _tag: "correct-memory", scope, statement: values.statement, supersedes }),
});

const controlNames: Readonly<Record<UserControlCommand["_tag"], string>> = {
  "enable-shared-context": "Enable shared context",
  "set-storage-limit": "Change archive limit",
  "create-shared-project": "Create shared project",
  "confirm-project-link": "Link project",
  "set-work-scope": "Choose work scope",
  "unlink-project": "Unlink project",
  "set-capture": "Change capture",
  "correct-memory": "Save correction",
  "forget-memory": "Forget memory",
  "reverse-suppression": "Undo suppression",
  "resolve-review": "Resolve review",
  "decide-proposal": "Decide plan proposal",
  "delete-scope": "Delete shared history",
  "set-routine": "Change day dream",
  "request-run-now": "Run day dream",
  "set-exposure": "Change context sharing",
  "set-provider-root": "Change import folder",
  "authorize-import": "Approve import selection",
  "decide-control-request": "Decide requested change",
};

function controlName(command: UserControlCommand): string {
  return controlNames[command._tag];
}

function describeControl(
  command: UserControlCommand,
  data: SharedContextAccountData,
  context: PanelContext,
): string {
  const project = (id: string) =>
    data.overview.sharedProjects.find((item) => item.sharedProjectId === id)?.name ??
    "Shared project";
  const environment = (id: string) =>
    context.environments.find((item) => item.environmentId === id)?.name ?? "Environment";
  switch (command._tag) {
    case "enable-shared-context":
      return `Enable a private account archive with a ${command.limitBytes / mib} MiB limit.`;
    case "set-storage-limit":
      return `Set the archive limit to ${command.limitBytes / mib} MiB. Existing history stays.`;
    case "create-shared-project":
      return `Create shared project: ${command.name}`;
    case "confirm-project-link":
      return `Link ${context.projects.find((item) => item.environmentId === command.environmentId && item.localProjectId === command.localProjectId)?.name ?? "the selected local project"} on ${environment(command.environmentId)} to ${project(command.sharedProjectId)}.`;
    case "set-work-scope": {
      const link = data.overview.links.find(
        (item) =>
          item.state === "active" &&
          item.environmentId === command.environmentId &&
          item.localProjectId === command.localProjectId &&
          item.generation === command.expectedGeneration,
      );
      const snapshot = data.records.find(
        (item) =>
          item.body._tag === "working-snapshot" &&
          item.body.workScope.sharedProjectId === link?.sharedProjectId &&
          item.body.workScope.workScopeId === command.workScopeId,
      );
      const label =
        snapshot?.body._tag === "working-snapshot"
          ? snapshot.body.workScope.label
          : "Selected task";
      return command.workScopeId === null
        ? "Clear the selected task and restore automatic exact-branch matching for this checkout."
        : `Select ${label} for the selected checkout on ${environment(command.environmentId)}.`;
    }
    case "unlink-project":
      return `Unlink the selected project on ${environment(command.environmentId)}. New capture and brief delivery stop.`;
    case "set-capture":
      return `${command.enabled ? "Resume" : "Pause"} capture ${command.target._tag === "account" ? "for the account" : `for the selected project on ${environment(command.target.environmentId)}`}.`;
    case "correct-memory":
      return `${command.scope._tag === "personal" ? "Personal correction" : `Correction for ${project(command.scope.sharedProjectId)}`}\n${command.statement}`;
    case "forget-memory":
      return "Review the current memory and collateral preview before forgetting it.";
    case "reverse-suppression":
      return "Stop excluding this memory and its known evidence. Deleted history stays deleted.";
    case "resolve-review":
      return `Review the current suggestion before choosing ${command.resolution === "accept-candidate" ? "accept" : command.resolution === "keep-current" ? "keep current" : "dismiss"}.`;
    case "decide-proposal":
      return `${command.decision === "accept" ? "Accept" : "Reject"} the current plan proposal for ${project(command.sharedProjectId)}.`;
    case "delete-scope":
      return "Review the current deletion scope and affected records before confirming.";
    case "set-routine":
      return `${command.enabled ? "Enable" : "Disable"} day dream at ${command.schedule.localTime} · ${command.schedule.timeZone}.\n${command.profile === null ? "No model selected" : `${command.profile.driver} · ${command.profile.model}\nUp to ${command.profile.bounds.maxInputBytes} input bytes, ${command.profile.bounds.maxOutputBytes} output bytes, ${command.profile.bounds.timeoutMs / 1000} seconds.`}`;
    case "request-run-now":
      return "Request day dream now. It joins or waits for an eligible shared run.";
    case "set-exposure":
      return `${command.enabled ? "Allow" : "Stop"} shared context for ${context.exposures.find((item) => exposureKey(item.target) === exposureKey(command.target))?.label ?? "the selected destination"}.`;
    case "set-provider-root":
      return `${command.enabled ? "Approve" : "Revoke"} folder ${command.originLabel} on ${environment(command.environmentId)}.\n${command.canonicalPath}`;
    case "authorize-import":
      return "Review this immutable selection through Import source history before approving it.";
    case "decide-control-request":
      return `${command.decision === "accept" ? "Approve" : "Reject"} the referenced requested change.`;
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

function requestActions(
  request: ControlRequest,
  data: SharedContextAccountData,
  context: PanelContext,
): ReadonlyArray<PanelAction> {
  const command = request.command;
  const reject = control("Reject request", {
    _tag: "decide-control-request",
    requestId: request.requestId,
    decision: "reject",
  });
  switch (command._tag) {
    case "delete-scope":
      return [
        {
          kind: "query",
          label: "Review deletion",
          query: { _tag: "deletion-preview", scope: command.scope },
          request,
        },
        reject,
      ];
    case "forget-memory":
      return [
        {
          kind: "query",
          label: "Review forgetting",
          query: { _tag: "forget-preview", record: command.record },
          request,
        },
        reject,
      ];
    case "decide-proposal":
      return [
        {
          kind: "query",
          label: "Review plan",
          query: { _tag: "record", recordId: command.proposal.recordId },
          request,
        },
        reject,
      ];
    case "resolve-review":
      return [
        {
          kind: "query",
          label: "Review suggestion",
          query: { _tag: "record", recordId: command.reviewItem.recordId },
          request,
        },
        reject,
      ];
    case "authorize-import": {
      const root = data.overview.controls.providerRoots.find(
        (item) => item.rootId === command.rootId && item.state === "active",
      );
      return root === undefined
        ? [reject]
        : [{ kind: "scan", label: "Review import files", root }, reject];
    }
    case "decide-control-request":
      return [reject];
    case "enable-shared-context":
    case "set-storage-limit":
    case "create-shared-project":
    case "confirm-project-link":
    case "set-work-scope":
    case "unlink-project":
    case "set-capture":
    case "correct-memory":
    case "reverse-suppression":
    case "set-routine":
    case "request-run-now":
    case "set-exposure":
    case "set-provider-root":
      return [
        control(
          "Approve request",
          { _tag: "decide-control-request", requestId: request.requestId, decision: "accept" },
          describeControl(command, data, context),
        ),
        reject,
      ];
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

export function receiptMessage(receipt: ControlReceipt): string {
  switch (receipt.outcome._tag) {
    case "applied":
      return "Saved.";
    case "replayed":
      return "This change was already saved.";
    case "deletion-accepted":
      return "Deletion accepted. Cleanup status appears below.";
    case "run-joined":
      return "Day dream joined the shared run. Its state appears below.";
    case "rejected": {
      const reasons = {
        capacity: "The archive has reached its limit. Increase the limit or delete history.",
        "not-enabled": "Enable shared context first.",
        "not-found": "This item is no longer available. Refresh and try again.",
        "stale-preview": "This preview changed. Review a new preview before you confirm.",
        "stale-revision": "This item changed. Refresh and review it again.",
        "proposal-superseded": "This plan proposal has been replaced. Review the current proposal.",
        "link-conflict": "This project link changed. Refresh and choose the link again.",
        "unknown-environment": "Link this environment to your account first.",
        "unqualified-profile": "Choose a qualified model before enabling day dream.",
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

function currentWorkSelection(data: SharedContextAccountData, link: ProjectLink) {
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
        message: "Work choices changed. Refresh the project link and try again.",
      }),
    );
  const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
  const choices = [
    { value: "null", label: "Automatic exact-branch matching" },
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
    title: "Choose work scope",
    description:
      "This choice applies only to this checkout. Automatic matching needs one exact branch match. Missing or ambiguous branches keep project context.",
    submitLabel: "Save work selection",
    fields: [
      choice(
        "workScope",
        "Work scope",
        choices,
        choices.some((item) => item.value === json(selected)) ? json(selected) : "",
      ),
    ],
    command: (values) => ({
      _tag: "set-work-scope",
      environmentId: link.environmentId,
      localProjectId: link.localProjectId,
      expectedGeneration: link.generation,
      workScopeId:
        values.workScope === "null"
          ? null
          : response.scopes.find((scope) => json(scope.workScopeId) === values.workScope)
              ?.workScopeId,
    }),
  } satisfies PanelForm;
  return Result.succeed({
    form,
    ...(response.next === null ? {} : { more: { ...action, after: response.next } }),
  });
}

export function buildSections(
  data: SharedContextAccountData,
  context: PanelContext,
): ReadonlyArray<PanelSection> {
  const overview = data.overview;
  const projectName = (id: string) =>
    overview.sharedProjects.find((project) => project.sharedProjectId === id)?.name ??
    "Shared project";
  const environmentName = (id: EnvironmentId) =>
    context.environments.find((environment) => environment.environmentId === id)?.name ??
    "Environment";
  const scopeName = (scope: RecordScope) =>
    scope._tag === "personal" ? "Personal" : projectName(scope.sharedProjectId);
  const recordTitle = (record: SharedRecord) => {
    const body = record.body;
    switch (body._tag) {
      case "memory":
        return `Memory · ${scopeName(body.scope)}`;
      case "correction":
        return `Correction · ${scopeName(body.scope)}`;
      case "accepted-plan":
        return `Accepted plan · ${projectName(body.sharedProjectId)}`;
      case "plan-proposal":
        return `Plan proposal · ${projectName(body.sharedProjectId)}`;
      case "progress":
        return `Progress · ${projectName(body.sharedProjectId)}`;
      case "working-snapshot":
        return `Work snapshot · ${body.workScope.label}`;
      case "review-item":
        return `Review · ${scopeName(body.scope)}`;
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
  };
  const records: PanelRow[] = data.records.map((record) => {
    const body = record.body;
    const remove: PanelAction = {
      kind: "delete",
      label: "Delete",
      scope: { _tag: "record", recordId: record.recordId },
    };
    let detail: string;
    let actions: ReadonlyArray<PanelAction>;
    switch (body._tag) {
      case "memory":
        detail = body.claim;
        actions = [
          formAction("Correct", correctionForm(body.scope, body.claim, ref(record))),
          { kind: "forget", label: "Forget", record: ref(record) },
          ...body.evidence.map((evidence, index): PanelAction => ({
            kind: "query",
            label: `Evidence ${index + 1}`,
            query: { _tag: "source", sourceUnitId: evidence.sourceUnitId },
          })),
          remove,
        ];
        break;
      case "correction":
        detail = body.statement;
        actions = [
          formAction("Change correction", correctionForm(body.scope, body.statement, ref(record))),
          remove,
        ];
        break;
      case "accepted-plan":
        detail = body.items.map((item) => item.text).join("\n");
        actions = [remove];
        break;
      case "plan-proposal":
        detail = body.items.map((item) => item.text).join("\n");
        actions = [
          control(
            body.baseAccepted === null ? "Accept plan" : "Accept change",
            {
              _tag: "decide-proposal",
              proposal: ref(record),
              sharedProjectId: body.sharedProjectId,
              decision: "accept",
            },
            "Accept this plan for the shared project?",
          ),
          control("Reject", {
            _tag: "decide-proposal",
            proposal: ref(record),
            sharedProjectId: body.sharedProjectId,
            decision: "reject",
          }),
        ];
        break;
      case "progress":
        detail = `${body.planItemKey}: ${body.state === "done" ? "Done" : "In progress"}`;
        actions = [remove];
        break;
      case "working-snapshot":
        detail = `${body.summary}\nHistory gaps: ${body.gaps.length}`;
        actions = [remove];
        break;
      case "review-item":
        detail = body.candidate;
        actions = [
          control(
            "Accept suggestion",
            { _tag: "resolve-review", reviewItem: ref(record), resolution: "accept-candidate" },
            "Use this suggestion for the displayed scope?",
          ),
          control("Keep current", {
            _tag: "resolve-review",
            reviewItem: ref(record),
            resolution: "keep-current",
          }),
          control("Dismiss", {
            _tag: "resolve-review",
            reviewItem: ref(record),
            resolution: "dismiss",
          }),
        ];
        break;
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
    return { key: record.recordId, title: recordTitle(record), detail, actions };
  });
  const projectChoices = overview.sharedProjects.map((project) => ({
    value: project.sharedProjectId,
    label: project.name,
  }));
  const localProjects = context.projects.map((project) => ({
    value: json([project.environmentId, project.localProjectId]),
    label: `${project.name} · ${environmentName(project.environmentId)}`,
  }));
  const linkForm: PanelForm = {
    title: "Link a project",
    description: "Choose each link explicitly. Capture and sharing stay separate controls.",
    submitLabel: "Confirm link",
    fields: [
      choice("local", "Project on an environment", localProjects),
      choice("shared", "Shared project", projectChoices),
    ],
    command: (values) => {
      const local = context.projects.find(
        (project) => json([project.environmentId, project.localProjectId]) === values.local,
      );
      const existing = overview.links.find(
        (link) =>
          link.environmentId === local?.environmentId &&
          link.localProjectId === local?.localProjectId,
      );
      return {
        _tag: "confirm-project-link",
        environmentId: local?.environmentId,
        localProjectId: local?.localProjectId,
        sharedProjectId: values.shared,
        expectedGeneration: existing?.generation ?? null,
      };
    },
  };
  const routine = overview.controls.routine;
  const profiles: DistillProfile[] = context.offers.map((offer) => ({
    driver: offer.driver,
    model: offer.model,
    bounds: offer.bounds,
    qualification: offer.qualification,
  }));
  if (
    routine.profile !== null &&
    routine.profile.qualification !== null &&
    !profiles.some((profile) => json(profile) === json(routine.profile))
  )
    profiles.push(routine.profile);
  const profileChoices = profiles.map((profile) => ({
    value: json(profile),
    label: `${profile.driver} · ${profile.model}`,
  }));
  const routineForm: PanelForm = {
    title: "Day dream schedule",
    description:
      "A qualified model is required. A run waits when no eligible environment is available.",
    submitLabel: "Save schedule",
    fields: [
      field("time", "Local time", routine.schedule.localTime, "time"),
      field("zone", "Time zone", routine.schedule.timeZone),
      choice(
        "profile",
        "Model",
        [{ value: "none", label: "No qualified model" }, ...profileChoices],
        routine.profile === null ? "none" : json(routine.profile),
      ),
    ],
    command: (values) => ({
      _tag: "set-routine",
      enabled: routine.enabled && values.profile !== "none",
      schedule: { localTime: values.time, timeZone: values.zone },
      profile: profiles.find((profile) => json(profile) === values.profile) ?? null,
    }),
  };
  const enabledRoutine =
    profiles.find(
      (profile) =>
        json(profile) === json(routine.profile) &&
        context.offers.some(
          (offer) =>
            offer.driver === profile.driver &&
            offer.model === profile.model &&
            json(offer.bounds) === json(profile.bounds) &&
            json(offer.qualification) === json(profile.qualification),
        ),
    ) ?? null;
  const rootForm: PanelForm = {
    title: "Choose an import folder",
    description: "Only the folder you approve can be scanned. Review content before importing it.",
    submitLabel: "Approve folder",
    fields: [
      choice(
        "environment",
        "Environment",
        context.environments.map((environment) => ({
          value: environment.environmentId,
          label: environment.name,
        })),
      ),
      choice("provider", "Source", [
        { value: "claude", label: "Claude" },
        { value: "codex", label: "Codex" },
        { value: "configured", label: "Markdown folder" },
      ]),
      field("path", "Folder path"),
      field("label", "Folder name"),
      choice(
        "layout",
        "Folder contents",
        [
          { value: "home", label: "Provider home" },
          { value: "memory", label: "Memories" },
          { value: "plans", label: "Plans" },
          { value: "markdown", label: "Markdown" },
        ],
        "home",
      ),
      choice(
        "markdownKind",
        "Markdown content",
        [
          { value: "memory", label: "Memory suggestions" },
          { value: "plan", label: "Plan suggestions" },
        ],
        "memory",
      ),
    ],
    command: (values) => ({
      _tag: "set-provider-root",
      environmentId: values.environment,
      kind: values.provider,
      canonicalPath: values.path,
      originLabel: values.label,
      layout: values.provider === "configured" ? "markdown" : values.layout,
      markdownKind: values.markdownKind,
      enabled: true,
    }),
  };
  const exposureChoices = context.exposures.map((item) => ({
    value: exposureKey(item.target),
    label: item.label,
  }));
  const exposureForm: PanelForm = {
    title: "Share context with a destination",
    description: "Choose the thread or scheduled task that may receive shared context.",
    submitLabel: "Turn sharing on",
    fields: [choice("target", "Destination", exposureChoices)],
    command: (values) => ({
      _tag: "set-exposure",
      target: context.exposures.find((item) => exposureKey(item.target) === values.target)?.target,
      enabled: true,
    }),
  };
  return [
    {
      key: "archive",
      title: "Manage shared context",
      description: "Account controls work even when your environments are offline.",
      actions: [
        formAction(
          "Archive limit",
          capacityForm(overview.usage.limitBytes ?? DEFAULT_SHARED_CONTEXT_LIMIT_BYTES, true),
        ),
        control(overview.controls.capturePaused ? "Resume capture" : "Pause capture", {
          _tag: "set-capture",
          target: { _tag: "account" },
          enabled: overview.controls.capturePaused,
        }),
        { kind: "delete", label: "Delete account archive", scope: { _tag: "account-archive" } },
      ],
      rows: [
        {
          key: "usage",
          title: `${(overview.usage.storedBytes / mib).toFixed(1)} MiB stored`,
          detail: `${overview.usage.limitBytes === null ? "Limit not set" : `${overview.usage.limitBytes / mib} MiB archive limit`}. ${overview.controls.capturePaused ? "Capture paused." : "Capture active for opted-in links."}`,
          status:
            overview.usage.state === "uploads-paused"
              ? "Uploads paused at the limit"
              : overview.usage.state === "near-limit"
                ? "Near the archive limit"
                : "Enabled",
          actions: [],
        },
      ],
    },
    {
      key: "projects",
      title: "Shared projects",
      actions: [
        formAction("Create shared project", {
          title: "Create a shared project",
          description: "Link the projects you want to share explicitly.",
          submitLabel: "Create project",
          fields: [field("name", "Name")],
          command: (values) => ({ _tag: "create-shared-project", name: values.name }),
        }),
        formAction("Link project", linkForm),
      ],
      rows: [
        ...overview.sharedProjects.map((project): PanelRow => ({
          key: project.sharedProjectId,
          title: project.name,
          detail: "Shared project",
          actions: [
            {
              kind: "delete",
              label: "Delete project history",
              scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
            },
            formAction(
              "Add correction",
              correctionForm({ _tag: "project", sharedProjectId: project.sharedProjectId }),
            ),
          ],
        })),
        ...overview.links.map((link): PanelRow => {
          const local = context.projects.find(
            (item) =>
              item.environmentId === link.environmentId &&
              item.localProjectId === link.localProjectId,
          );
          const selected = currentWorkSelection(data, link);
          const snapshot = data.records.find(
            (item) =>
              item.body._tag === "working-snapshot" &&
              item.body.workScope.sharedProjectId === link.sharedProjectId &&
              item.body.workScope.workScopeId === selected?.workScopeId,
          );
          const workLabel =
            snapshot?.body._tag === "working-snapshot"
              ? `Selected work: ${snapshot.body.workScope.label}`
              : "Selected task";
          return {
            key: json([link.environmentId, link.localProjectId]),
            title: `${local?.name ?? "Linked checkout"} · ${projectName(link.sharedProjectId)} · ${environmentName(link.environmentId)}`,
            detail:
              link.state === "active"
                ? `${local?.path === undefined ? "" : `${local.path}\n`}${link.captureEnabled ? "Capture on" : "Capture off"}\n${selected?.workScopeId == null ? "Work scope: automatic exact-branch matching" : workLabel}`
                : "Unlinked",
            actions:
              link.state === "active"
                ? [
                    { kind: "work-scope", label: "Choose work scope", link, after: null },
                    ...(selected?.workScopeId == null
                      ? []
                      : [
                          control(
                            "Clear work selection",
                            {
                              _tag: "set-work-scope",
                              environmentId: link.environmentId,
                              localProjectId: link.localProjectId,
                              expectedGeneration: link.generation,
                              workScopeId: null,
                            },
                            "Clear this task choice? Automatic matching will attach only one exact branch match. Missing or ambiguous branches keep project context.",
                          ),
                        ]),
                    control(
                      link.captureEnabled ? "Pause project capture" : "Enable project capture",
                      {
                        _tag: "set-capture",
                        target: {
                          _tag: "link",
                          environmentId: link.environmentId,
                          localProjectId: link.localProjectId,
                        },
                        enabled: !link.captureEnabled,
                      },
                    ),
                    control(
                      "Unlink",
                      {
                        _tag: "unlink-project",
                        environmentId: link.environmentId,
                        localProjectId: link.localProjectId,
                        expectedGeneration: link.generation,
                      },
                      "Unlink this project? New capture and brief delivery stop. Retained history stays until you delete it.",
                    ),
                  ]
                : [],
          };
        }),
      ],
    },
    {
      key: "records",
      title: "Memories, plans and review",
      description: `${overview.reviewItems} review items. This page shows up to 50 records.`,
      actions: [formAction("Personal correction", correctionForm({ _tag: "personal" }))],
      rows: records,
    },
    {
      key: "routine",
      title: "Day dream",
      description:
        "Nightly consolidation creates suggestions from captured work. It stays separate from capture.",
      actions: [
        formAction("Schedule and model", routineForm),
        ...(routine.enabled
          ? [
              control("Disable day dream", {
                _tag: "set-routine",
                enabled: false,
                schedule: routine.schedule,
                profile: routine.profile,
              }),
            ]
          : enabledRoutine === null
            ? []
            : [
                control(
                  "Enable day dream",
                  {
                    _tag: "set-routine",
                    enabled: true,
                    schedule: routine.schedule,
                    profile: enabledRoutine,
                  },
                  "Enable nightly consolidation with this exact model and its limits?",
                ),
              ]),
        control(
          "Run now",
          { _tag: "request-run-now", purpose: "day-dream" },
          "Request day dream now? It will join or wait for an eligible shared run.",
        ),
      ],
      rows: [
        {
          key: "schedule",
          title: routine.enabled ? "Day dream enabled" : "Day dream disabled",
          detail: `${routine.schedule.localTime} · ${routine.schedule.timeZone}\n${routine.profile === null ? "No qualified model is selected." : `${routine.profile.driver} · ${routine.profile.model}\nEach run: up to ${routine.profile.bounds.maxInputBytes / 1024} KiB input, ${routine.profile.bounds.maxOutputBytes / 1024} KiB output, ${routine.profile.bounds.timeoutMs / 1000} seconds. ${enabledRoutine === null ? "Current availability is unverified." : "Qualification verified for this environment."}`}`,
          actions: [],
        },
        ...overview.runs.map((run): PanelRow => ({
          key: run.runId,
          title: "Day dream run",
          detail: runState(run.state),
          status: `${run.inputCount} inputs · ${run.joinedRequests} joined requests`,
          actions: [
            { kind: "query", label: "Input outcomes", query: { _tag: "run", runId: run.runId } },
          ],
        })),
      ],
    },
    {
      key: "imports",
      title: "Import source history",
      description:
        "Imports add selected evidence. Imported memories and plans stay suggestions until reviewed.",
      actions: [formAction("Choose folder", rootForm)],
      rows: [
        ...overview.controls.providerRoots.map((root): PanelRow => ({
          key: root.rootId,
          title: `${root.originLabel} · ${environmentName(root.environmentId)}`,
          detail: root.canonicalPath,
          status: root.state === "active" ? "Folder approved" : "Folder revoked",
          actions:
            root.state === "active"
              ? [
                  { kind: "scan", label: "Review files", root },
                  control(
                    "Revoke folder",
                    {
                      _tag: "set-provider-root",
                      environmentId: root.environmentId,
                      kind: root.kind,
                      canonicalPath: root.canonicalPath,
                      originLabel: root.originLabel,
                      layout: root.layout,
                      markdownKind: root.markdownKind,
                      enabled: false,
                    },
                    "Revoke this folder? Pending imports will need a current grant.",
                  ),
                ]
              : [
                  control("Approve folder again", {
                    _tag: "set-provider-root",
                    environmentId: root.environmentId,
                    kind: root.kind,
                    canonicalPath: root.canonicalPath,
                    originLabel: root.originLabel,
                    layout: root.layout,
                    markdownKind: root.markdownKind,
                    enabled: true,
                  }),
                ],
        })),
        ...data.importGrants.map((grant): PanelRow => ({
          key: grant.importGrantId,
          title: `Import · ${projectName(grant.sharedProjectId)}`,
          detail: `${grant.selections.length} selected artifacts`,
          status:
            grant.state === "uploaded"
              ? "Imported"
              : grant.state === "revoked"
                ? "Revoked"
                : "Approved, waiting for upload",
          actions: [],
        })),
      ],
    },
    {
      key: "exposure",
      title: "Context sharing",
      description: "Threads and scheduled tasks receive shared context only after you opt them in.",
      actions: [formAction("Choose destination", exposureForm)],
      rows: overview.controls.exposures.map((exposure): PanelRow => ({
        key: exposureKey(exposure.target),
        title:
          context.exposures.find(
            (item) => exposureKey(item.target) === exposureKey(exposure.target),
          )?.label ?? (exposure.target._tag === "thread" ? "Thread" : "Scheduled task"),
        detail: exposure.enabled ? "Sharing on" : "Sharing off",
        actions: [
          control(
            exposure.enabled ? "Turn off" : "Turn on",
            { _tag: "set-exposure", target: exposure.target, enabled: !exposure.enabled },
            exposure.enabled
              ? undefined
              : "Allow this destination to receive eligible shared context?",
          ),
        ],
      })),
    },
    {
      key: "requests",
      title: "Requested changes",
      actions: [],
      rows: overview.pendingRequests
        .filter((request) => request.state === "pending")
        .map((request): PanelRow => ({
          key: request.requestId,
          title: controlName(request.command),
          detail: `${request.proposer._tag === "routine" ? "Requested by day dream" : "Requested by an agent"}\n${describeControl(request.command, data, context)}`,
          actions: requestActions(request, data, context),
        })),
    },
    {
      key: "suppression",
      title: "Forgotten memories",
      description: "Undo ends the suppression. It does not restore deleted history.",
      actions: [],
      rows: overview.suppressions.map((suppression): PanelRow => ({
        key: suppression.suppressionId,
        title: "Memory suppression",
        detail: `${suppression.units.length} supporting source units`,
        status:
          suppression.state === "active" ? "Excluded from automatic use" : "Suppression reversed",
        actions:
          suppression.state === "active"
            ? [
                {
                  kind: "query",
                  label: "View forgotten memory",
                  query: { _tag: "record", recordId: suppression.record.recordId },
                },
                control(
                  "Undo suppression",
                  {
                    _tag: "reverse-suppression",
                    suppressionId: suppression.suppressionId,
                    expectedChangedAt: suppression.changedAt,
                  },
                  "Stop excluding this memory and its known evidence from automatic use?",
                ),
              ]
            : [],
      })),
    },
    {
      key: "deletions",
      title: "Deletion status",
      description: "Active data removal and later cleanup have separate states.",
      actions: [],
      rows: overview.deletions.map((deletion): PanelRow => ({
        key: deletion.deletionId,
        title:
          deletion.scope._tag === "account-archive"
            ? "Account archive"
            : deletion.scope._tag === "shared-project"
              ? projectName(deletion.scope.sharedProjectId)
              : "Selected shared history",
        detail: {
          accepted: "Deletion accepted",
          "active-store-removed": "Removed from active storage",
          "cleanup-pending": "Removed, cleanup pending",
          purged: "Cleanup complete",
        }[deletion.state],
        actions: [],
      })),
    },
  ];
}

const runState = (
  state: Extract<AccountQueryResult, { readonly _tag: "run" }>["run"]["state"],
): string => {
  switch (state._tag) {
    case "pending":
      return {
        "routine-disabled": "Waiting: day dream is disabled",
        "no-profile": "Waiting: no model selected",
        "unqualified-profile": "Waiting: model qualification required",
        "no-eligible-environment": "Waiting for an eligible environment",
        "recovery-hold": "Waiting for account recovery checks",
      }[state.reason];
    case "claimed":
      return "Running on an eligible environment";
    case "published":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
};

export function recordScopeName(
  scope: RecordScope,
  project: (id: SharedProjectId) => string,
): string {
  switch (scope._tag) {
    case "personal":
      return "Personal";
    case "project":
      return project(scope.sharedProjectId);
    case "work":
      return `${project(scope.sharedProjectId)} · selected work`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

export function previewResult(
  result: AccountQueryResult,
  data: SharedContextAccountData,
  request?: ControlRequest,
  subject?: SharedRecord,
): { readonly title: string; readonly text: string; readonly confirm: PanelAction | null } {
  const preview = accountPreview(result, data, subject);
  if (request === undefined) return preview;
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
    default:
      break;
  }
  if (!current || request.state !== "pending")
    return {
      ...preview,
      text: `${preview.text}\n\nThis request changed. Reject it or review a new request.`,
      confirm: null,
    };
  return {
    ...preview,
    confirm: control(
      "Approve reviewed request",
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
  subject: SharedRecord | undefined,
): { readonly title: string; readonly text: string; readonly confirm: PanelAction | null } {
  const known = subject === undefined ? data.records : [subject, ...data.records];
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
          : "Related shared record";
  };
  switch (result._tag) {
    case "forget-preview": {
      const memory = find(result.preview.record)?.body;
      return {
        title: "Forget this memory?",
        text: [
          recordName(result.preview.record),
          ...(memory?._tag === "memory"
            ? [`Applies to: ${recordScopeName(memory.scope, project)}`]
            : []),
          "",
          `${result.preview.units.length} supporting source units will be excluded from automatic use.`,
          ...result.preview.collateral.map(
            (item) =>
              `${recordName(item.record)}: ${item.outcome === "keeps-other-support" ? "keeps other support" : "will remain without evidence"}`,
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
    case "deletion-preview":
      return {
        title: "Delete this shared history?",
        text: `${result.preview.unitCount} source units will be removed.\n${result.preview.derived.map((item) => `${recordName(item.record)}: ${item.outcome === "invalidated" ? "will be invalidated" : "keeps other support"}`).join("\n")}\n\nThis does not delete local provider history.`,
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
    case "source":
      return {
        title: "Source evidence",
        text: `${result.source.manifest.sourceClass}\n${result.source.maskedText}`,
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
                  : `${body.planItemKey}: ${body.state}`;
      return { title: "Shared record", text, confirm: null };
    }
    case "run":
      return {
        title: "Day dream input outcomes",
        text: `${runState(result.run.state)}\n${result.run.inputOutcomes === undefined ? "Per-input details are not available yet." : result.run.inputOutcomes.map((outcome, index) => `Input ${index + 1}: ${outcome.outcome}${outcome.reason ? ` · ${outcome.reason.replaceAll("-", " ")}` : ""}`).join("\n")}`,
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
        text: "Enable shared context before continuing.",
        confirm: null,
      };
    case "overview":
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
