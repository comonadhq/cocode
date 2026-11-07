import { PROVIDER_DISPLAY_NAMES, type EnvironmentId, type ProjectId } from "@cocode/contracts";
import {
  SharedRecordKind,
  type AccountId,
  type AccountQuery,
  type ControlRequest,
  type ControlRequestId,
  type DayDreamRunId,
  type DeletionId,
  type DeletionScope,
  type DeletionState,
  type DistillOffer,
  type DistillProfile,
  type EnvironmentBindingView,
  type ExposureGrant,
  type ExposureTarget,
  type ImportGrant,
  type ImportGrantId,
  type ProjectLink,
  type ProviderRootGrant,
  type ProviderRootId,
  type ProviderRootKind,
  type RecordId,
  type RecordRef,
  type RecordScope,
  type RunState,
  type SharedProjectId,
  type SharedRecord,
  type Suppression,
  type SuppressionId,
  type UsageView,
  type UserControlCommand,
} from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as Schema from "effect/Schema";
import {
  capacityForm,
  exposureKey,
  recordScopeName,
  type PanelAction,
  type PanelChoice,
  type PanelContext,
  type PanelField,
  type PanelForm,
} from "./sharedContextPanel.ts";
import {
  DEFAULT_SHARED_CONTEXT_LIMIT_BYTES,
  type SharedContextAccountData,
  type SharedContextAccountView,
} from "./sharedContextState.ts";

export type Tone = "success" | "warning" | "error" | "info" | "neutral";

/** @public */
export const RECORD_FILTERS = {
  review: { label: "To review", kinds: ["review-item", "plan-proposal"] },
  memories: { label: "Memories", kinds: ["memory", "correction"] },
  plans: {
    label: "Plans",
    kinds: ["accepted-plan", "plan-proposal", "progress", "working-snapshot"],
  },
  all: { label: "All", kinds: SharedRecordKind.literals },
} as const satisfies Record<
  string,
  { readonly label: string; readonly kinds: ReadonlyArray<SharedRecordKind> }
>;

export type RecordFilter = keyof typeof RECORD_FILTERS;

export interface Status {
  readonly label: string;
  readonly tone: Tone;
}

export interface RowAction {
  readonly name: string;
  readonly intent: PanelAction;
}

export interface Toggle {
  readonly checked: boolean;
  readonly name: string;
  readonly intent: PanelAction;
}

export type LiveAction = RowAction & { readonly blocked: string | null };

export type EnvironmentAccess = "offline" | "no-settings-access" | "settings-access";

export interface PageEnvironment {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly access: EnvironmentAccess;
}

export interface PageContext {
  readonly environments: ReadonlyArray<PageEnvironment>;
  readonly projects: PanelContext["projects"];
  readonly destinationTitle: (target: ExposureTarget) => string | null;
  readonly checks: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
}

export type ViewState =
  | {
      readonly kind: "signed-out";
      readonly title: string;
      readonly detail: string;
      readonly signInBlocked: string | null;
    }
  | { readonly kind: "loading"; readonly title: string }
  | {
      readonly kind: "failed";
      readonly title: string;
      readonly detail: string;
      readonly retry: string;
    }
  | {
      readonly kind: "disabled";
      readonly title: string;
      readonly detail: string;
      readonly enable: PanelAction;
    }
  | { readonly kind: "ready" | "refreshing"; readonly title: string };

export interface Page {
  readonly summary: Summary;
  readonly attention: Attention;
  readonly records: Records;
  readonly projects: Projects;
  readonly destinations: Destinations;
  readonly imports: Imports;
  readonly dayDream: DayDream;
  readonly environments: Environments;
  readonly history: History;
}

export type SectionKey = keyof Page;

export interface Summary {
  readonly title: string;
  readonly meaning: string;
  readonly coverage: Coverage;
  readonly capture: Toggle & {
    readonly title: string;
    readonly meaning: string;
    readonly status: Status;
  };
  readonly usage: Usage;
  readonly changeLimit: PanelAction;
}

export type Coverage = Status & {
  readonly kind: "no-projects" | "no-links" | "paused" | "capture-off" | "capturing";
  readonly detail: string;
  readonly next: PanelAction | null;
};

export interface Usage {
  readonly title: string;
  readonly name: string;
  readonly detail: string;
  readonly status: Status;
  readonly fraction: number | null;
}

export interface Attention {
  readonly title: string;
  readonly requests: ReadonlyArray<RequestRow>;
  readonly review: {
    readonly label: string;
    readonly action: string;
    readonly filter: RecordFilter;
  } | null;
  readonly empty: string | null;
}

export interface RequestRow {
  readonly key: ControlRequestId;
  readonly title: string;
  readonly proposer: string;
  readonly description: string;
  readonly review: RowAction | null;
  readonly approve: RowAction | null;
  readonly reject: RowAction;
}

export interface Paging<Cursor> {
  readonly first: { readonly label: string; readonly name: string };
  readonly next: { readonly label: string; readonly name: string; readonly after: Cursor } | null;
}

export interface Records {
  readonly title: string;
  readonly filterName: string;
  readonly filter: RecordFilter;
  readonly filters: ReadonlyArray<{ readonly value: RecordFilter; readonly label: string }>;
  readonly rows: ReadonlyArray<RecordRow>;
  readonly empty: string | null;
  readonly addMemory: PanelAction;
  readonly paging: Paging<RecordId> | null;
}

export interface RecordRow {
  readonly key: RecordId;
  readonly kind: SharedRecordKind;
  readonly kindLabel: string;
  readonly scopeLabel: string;
  readonly text: string;
  readonly provenance: string;
  readonly tone: Tone;
  readonly decisions: ReadonlyArray<RowAction>;
  readonly more: ReadonlyArray<RowAction>;
  readonly moreName: string;
}

export interface Projects {
  readonly title: string;
  readonly meaning: string;
  readonly create: PanelAction;
  readonly link: PanelAction | null;
  readonly linkHint: string | null;
  readonly rows: ReadonlyArray<SharedProjectRow>;
  readonly empty: string | null;
}

export interface SharedProjectRow {
  readonly key: SharedProjectId;
  readonly name: string;
  readonly summary: string;
  readonly moreName: string;
  readonly links: ReadonlyArray<LinkRow>;
  readonly addMemory: RowAction;
  readonly deleteHistory: RowAction;
}

interface LinkBase {
  readonly key: string;
  readonly checkout: string;
  readonly environment: string;
  readonly path: string | null;
  readonly status: Status;
}

export type LinkRow =
  | (LinkBase & {
      readonly state: "active";
      readonly detail: string | null;
      readonly capture: Toggle;
      readonly workScope: {
        readonly label: string;
        readonly choose: RowAction;
        readonly clear: RowAction | null;
      };
      readonly unlink: RowAction;
      readonly moreName: string;
    })
  | (LinkBase & { readonly state: "replaced" | "unlinked"; readonly detail: string });

export interface Destinations {
  readonly title: string;
  readonly meaning: string;
  readonly add: string;
  readonly rows: ReadonlyArray<DestinationRow>;
  readonly empty: string | null;
}

export interface DestinationRow {
  readonly key: string;
  readonly kind: ExposureTarget["_tag"];
  readonly kindLabel: string;
  readonly label: string;
  readonly environment: string;
  readonly status: Status;
  readonly sharing: Toggle;
}

export interface DestinationCandidate {
  readonly target: ExposureTarget;
  readonly title: string;
}

export interface DestinationChoices {
  readonly groups: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly options: ReadonlyArray<DestinationRow>;
  }>;
  readonly more: string | null;
  readonly empty: string | null;
}

export interface Imports {
  readonly title: string;
  readonly meaning: string;
  readonly addFolder: ReadonlyArray<PanelAction>;
  readonly folders: ReadonlyArray<FolderRow>;
  readonly grants: ReadonlyArray<GrantRow>;
  readonly paging: Paging<ImportGrantId> | null;
  readonly detectionLimit: string;
  readonly empty: string | null;
}

export interface FolderRow {
  readonly key: ProviderRootId;
  readonly label: string;
  readonly environment: string;
  readonly path: string;
  readonly source: string;
  readonly state: ProviderRootGrant["state"];
  readonly status: Status;
  readonly review: LiveAction | null;
  readonly revoke: RowAction | null;
  readonly approveAgain: RowAction | null;
  readonly moreName: string;
}

export interface GrantRow {
  readonly key: ImportGrantId;
  readonly project: string;
  readonly detail: string;
  readonly state: ImportGrant["state"];
  readonly status: Status;
}

export interface DayDream {
  readonly title: string;
  readonly meaning: string;
  readonly status: Status & { readonly enabled: boolean; readonly blocker: string | null };
  readonly schedule: string;
  readonly model: string | null;
  readonly limits: string | null;
  readonly offers: OfferState;
  readonly findModels: FindModels;
  readonly edit: PanelAction;
  readonly enable: PanelAction | null;
  readonly disable: PanelAction | null;
  readonly runNow: PanelAction | null;
  readonly runs: ReadonlyArray<RunRow>;
}

export type OfferState =
  | { readonly kind: "unchecked"; readonly hint: string }
  | { readonly kind: "none"; readonly reason: string }
  | { readonly kind: "available"; readonly count: number; readonly summary: string };

export interface FindModels {
  readonly label: string;
  readonly targets: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }>;
  readonly skipped: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly reason: string;
  }>;
  readonly blocked: string | null;
}

export interface RunRow {
  readonly key: DayDreamRunId;
  readonly title: string;
  readonly status: Status;
  readonly detail: string;
  readonly outcomes: RowAction;
}

export interface Environments {
  readonly title: string;
  readonly meaning: string;
  readonly rows: ReadonlyArray<EnvironmentRow>;
  readonly empty: string | null;
}

export type EnvironmentCheck =
  | {
      readonly kind: "ready";
      readonly label: string;
      readonly name: string;
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "blocked";
      readonly label: string;
      readonly name: string;
      readonly reason: string;
    };

export interface EnvironmentRow {
  readonly key: EnvironmentId;
  readonly name: string;
  readonly binding: EnvironmentBindingView["state"];
  readonly status: Status;
  readonly connection: Status;
  readonly detail: string;
  readonly check: EnvironmentCheck;
  readonly local: LocalCheck;
  readonly unlink: ReadonlyArray<RowAction>;
}

export type LocalCheck =
  | { readonly kind: "unchecked" }
  | {
      readonly kind: "checked";
      readonly status: Status;
      readonly detail: string;
      readonly held: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
      readonly clearHeld: ClearHeld | null;
    };

export interface ClearHeld {
  readonly label: string;
  readonly name: string;
  readonly confirmation: string;
  readonly accountId: AccountId;
  readonly blocked: string | null;
}

export interface History {
  readonly title: string;
  readonly summary: string;
  readonly suppressions: ReadonlyArray<SuppressionRow>;
  readonly deletions: ReadonlyArray<DeletionRow>;
  readonly deleteArchive: PanelAction;
  readonly deleteArchiveDetail: string;
}

export interface SuppressionRow {
  readonly key: SuppressionId;
  readonly title: string;
  readonly detail: string;
  readonly state: Suppression["state"];
  readonly status: Status;
  readonly view: RowAction | null;
  readonly undo: RowAction | null;
}

export interface DeletionRow {
  readonly key: DeletionId;
  readonly scope: string;
  readonly state: DeletionState;
  readonly status: Status;
}

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const mib = 1_048_576;

const SHARED_CONTEXT = "Shared context";

const SECTION_TITLES = {
  summary: SHARED_CONTEXT,
  attention: "Needs your review",
  records: "Memories and plans",
  projects: "Shared projects",
  destinations: "Sharing",
  imports: "Imports",
  dayDream: "Day dream",
  environments: "Environments",
  history: "History and deletion",
} satisfies Record<SectionKey, string>;

const isSectionKey = (value: string): value is SectionKey => value in SECTION_TITLES;

export const SECTION_ORDER: ReadonlyArray<SectionKey> =
  Object.keys(SECTION_TITLES).filter(isSectionKey);

export const LABELS = {
  page: SHARED_CONTEXT,
  signIn: "Sign in",
  refresh: "Refresh shared context",
  checked: (time: string) => `Checked ${time}`,
  cancel: "Cancel",
  close: "Close",
  previous: "Previous",
  next: "Next",
  pageOf: (page: number, pages: number) => `${page} / ${pages}`,
  search: "Search threads and scheduled tasks",
  clearSearch: "Clear search",
  reviewImport: (folder: string) => `Review import · ${folder}`,
  reviewImportDetail:
    "Files stay local until you approve this exact selection. Check reviewed text for secrets. Imported memories and plans stay suggestions.",
} as const;

const SHARED_CONTEXT_MEANING =
  "Shared context keeps selected memories and plans in a private account archive. Capture, imports and day dream each need their own approval.";
const CAPTURE_MEANING =
  "Capture records work from linked checkouts into your private archive. Pausing keeps existing history.";
const DAY_DREAM_MEANING =
  "Each night, day dream turns captured work into suggested memories and plan updates. Nothing changes until you review it.";
const UNAVAILABLE = "Shared context is unavailable because account services are not configured.";
const LIMIT_PROMISE =
  "History stays until you delete it. Reaching the limit pauses uploads. It removes nothing.";

const CONTROL_TITLES = {
  "enable-shared-context": "Turn on shared context",
  "set-storage-limit": "Change archive limit",
  "create-shared-project": "Create shared project",
  "confirm-project-link": "Link project",
  "set-work-scope": "Choose work scope",
  "unlink-project": "Unlink project",
  "set-capture": "Change capture",
  "correct-memory": "Add memory",
  "forget-memory": "Forget memory",
  "reverse-suppression": "Undo forgetting",
  "resolve-review": "Resolve suggestion",
  "decide-proposal": "Decide plan proposal",
  "delete-scope": "Delete shared history",
  "set-routine": "Change day dream",
  "request-run-now": "Run day dream",
  "set-exposure": "Change context sharing",
  "set-provider-root": "Change import folder",
  "authorize-import": "Approve import selection",
  "decide-control-request": "Decide requested change",
} satisfies Record<UserControlCommand["_tag"], string>;

const RECORD_EMPTY = {
  review:
    "Nothing to review. Day dream and imports create suggestions. Nothing changes until you decide.",
  memories:
    "No memories yet. Memories appear after day dream reviews captured work, after an import, or when you add one.",
  plans: "No plans yet. A plan appears after you accept a plan proposal.",
  all: "No shared records yet.",
} satisfies Record<RecordFilter, string>;

const isRecordFilter = (value: string): value is RecordFilter => value in RECORD_FILTERS;

type DirectCommand = Exclude<
  UserControlCommand,
  {
    readonly _tag:
      | "delete-scope"
      | "forget-memory"
      | "decide-proposal"
      | "resolve-review"
      | "authorize-import"
      | "decide-control-request";
  }
>;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const shorten = (text: string) => {
  const line = text.split("\n")[0] ?? text;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};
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
const formAction = (label: string, form: PanelForm): PanelAction => ({ kind: "form", label, form });
const named = (name: string, intent: PanelAction): RowAction => ({ name, intent });
const ref = (record: SharedRecord): RecordRef => ({
  recordId: record.recordId,
  revision: record.revision,
});

const destinationLabel = (target: ExposureTarget, title: string | null) => {
  const kind = target._tag === "thread" ? "thread" : "scheduled task";
  if (title === null) return `Unknown ${kind}`;
  return title.trim() === "" ? `Untitled ${kind}` : title;
};

const environmentLabel = (environments: ReadonlyArray<PageEnvironment>, id: EnvironmentId) =>
  environments.find((item) => item.environmentId === id)?.name ??
  `Unknown environment · ${id.slice(0, 8)}`;

function accessBlocker(environments: ReadonlyArray<PageEnvironment>, id: EnvironmentId) {
  const name = environmentLabel(environments, id);
  const access = environments.find((item) => item.environmentId === id)?.access ?? "offline";
  switch (access) {
    case "offline":
      return `${name} is offline.`;
    case "no-settings-access":
      return `Connect to ${name} with settings access to use this.`;
    case "settings-access":
      return null;
    default: {
      const unhandled: never = access;
      return unhandled;
    }
  }
}

function knownProjects(context: PageContext): PanelContext["projects"] {
  const projects = new Map(
    context.projects.map((project) => [
      json([project.environmentId, project.localProjectId]),
      project,
    ]),
  );
  for (const [environmentId, status] of context.checks)
    for (const project of status.localProjects) {
      const key = json([environmentId, project.localProjectId]);
      projects.set(key, { ...projects.get(key), ...project, environmentId });
    }
  return [...projects.values()];
}

function namesFor(
  data: SharedContextAccountData,
  context: PageContext,
  projects: PanelContext["projects"],
) {
  const environment = (id: EnvironmentId) => environmentLabel(context.environments, id);
  const project = (id: SharedProjectId) =>
    data.overview.sharedProjects.find((item) => item.sharedProjectId === id)?.name ??
    "Shared project";
  const checkout = (environmentId: EnvironmentId, localProjectId: ProjectId) =>
    projects.find(
      (item) => item.environmentId === environmentId && item.localProjectId === localProjectId,
    )?.name ?? "Linked checkout";
  const title = (target: ExposureTarget) =>
    destinationLabel(target, context.destinationTitle(target));
  const destination = (target: ExposureTarget) =>
    `“${title(target)}” on ${environment(target.environmentId)}`;
  const scope = (value: RecordScope) => recordScopeName(value, project);
  return { environment, project, checkout, title, destination, scope };
}
type Names = ReturnType<typeof namesFor>;

/** @public */
export function isDangerous(action: PanelAction): boolean {
  return (
    action.kind === "delete" ||
    action.kind === "forget" ||
    (action.kind === "control" && action.destructive === true)
  );
}

export function describeView(view: SharedContextAccountView, cloudConfigured: boolean): ViewState {
  switch (view.kind) {
    case "signed-out": {
      const blocked = cloudConfigured ? null : UNAVAILABLE;
      return {
        kind: "signed-out",
        title: "Sign in to use shared context",
        detail:
          blocked ??
          "Shared context keeps selected memories and plans in a private account archive.",
        signInBlocked: blocked,
      };
    }
    case "loading":
      return { kind: "loading", title: "Loading shared context…" };
    case "failed":
      return {
        kind: "failed",
        title: "Could not load shared context",
        detail: view.message,
        retry: "Try again",
      };
    case "disabled":
      return {
        kind: "disabled",
        title: "Turn on shared context",
        detail: LIMIT_PROMISE,
        enable: formAction("Turn on", capacityForm()),
      };
    case "ready":
      return view.refreshing
        ? { kind: "refreshing", title: "Refreshing shared context…" }
        : { kind: "ready", title: "Shared context is on" };
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

export function buildPage(
  data: SharedContextAccountData,
  context: PageContext,
  filter: RecordFilter,
): Page {
  const projects = knownProjects(context);
  const names = namesFor(data, context, projects);
  const projectSection = buildProjects(data, context, projects, names);
  const environments = buildEnvironments(data, context, projects, names);
  return {
    summary: buildSummary(data, projectSection),
    attention: buildAttention(data, context, names),
    records: buildRecords(data, filter, names),
    projects: projectSection,
    destinations: buildDestinations(data, context, names),
    imports: buildImports(data, context, names),
    dayDream: buildDayDream(data, context, environments),
    environments,
    history: buildHistory(data, names),
  };
}

function buildSummary(data: SharedContextAccountData, projects: Projects): Summary {
  const overview = data.overview;
  const paused = overview.controls.capturePaused;
  const active = overview.links.filter((link) => link.state === "active");
  const capturing = active.filter((link) => link.captureEnabled).length;
  const coverage: Coverage =
    overview.sharedProjects.length === 0
      ? {
          kind: "no-projects",
          label: "Nothing is captured yet",
          tone: "info",
          detail:
            "Create a shared project, then link a project on an environment. Capture starts only for linked projects.",
          next: projects.create,
        }
      : active.length === 0
        ? {
            kind: "no-links",
            label: "No linked checkouts",
            tone: "info",
            detail:
              "Link a project on an environment to a shared project. Capture starts only for linked projects.",
            next: projects.link,
          }
        : paused
          ? {
              kind: "paused",
              label: "Capture paused",
              tone: "warning",
              detail: "Capture is paused for the whole account. Existing history stays.",
              next: null,
            }
          : capturing === 0
            ? {
                kind: "capture-off",
                label: "Capture is off for every linked checkout",
                tone: "neutral",
                detail: "Turn on capture for a checkout under Shared projects.",
                next: null,
              }
            : {
                kind: "capturing",
                label: `Capturing ${plural(capturing, "linked checkout", "linked checkouts")}`,
                tone: "success",
                detail: "New work from these checkouts goes to your private archive.",
                next: null,
              };
  const limit = overview.usage.limitBytes;
  const usageStatus = {
    ok: { label: "Below the limit", tone: "success" },
    "near-limit": { label: "Near the limit", tone: "warning" },
    "uploads-paused": { label: "Uploads paused at the limit", tone: "error" },
  } satisfies Record<UsageView["state"], Status>;
  return {
    title: SECTION_TITLES.summary,
    meaning: SHARED_CONTEXT_MEANING,
    coverage,
    capture: {
      title: "Capture",
      checked: !paused,
      name: "Capture for the whole account",
      intent: control(paused ? "Resume capture" : "Pause capture", {
        _tag: "set-capture",
        target: { _tag: "account" },
        enabled: paused,
      }),
      meaning: CAPTURE_MEANING,
      status: paused ? { label: "Paused", tone: "warning" } : { label: "On", tone: "success" },
    },
    usage: {
      title: `${(overview.usage.storedBytes / mib).toFixed(1)} MiB stored`,
      name: "Archive usage",
      detail:
        limit === null
          ? "No archive limit is set. History stays until you delete it."
          : `${limit / mib} MiB archive limit. ${LIMIT_PROMISE}`,
      status: usageStatus[overview.usage.state],
      fraction: limit === null ? null : Math.min(1, overview.usage.storedBytes / limit),
    },
    changeLimit: formAction(
      "Change limit",
      capacityForm(limit ?? DEFAULT_SHARED_CONTEXT_LIMIT_BYTES, true),
    ),
  };
}

function buildAttention(
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): Attention {
  const requests = data.overview.pendingRequests
    .filter((request) => request.state === "pending")
    .map((request) => requestRow(request, data, context, names));
  const count = data.overview.reviewItems;
  const review: Attention["review"] =
    count === 0
      ? null
      : {
          label: `${plural(count, "suggestion", "suggestions")} to review`,
          action: "Review",
          filter: "review",
        };
  return {
    title: SECTION_TITLES.attention,
    requests,
    review,
    empty:
      requests.length === 0 && review === null
        ? "Nothing needs your review. Agents and day dream can only ask. You decide each request."
        : null,
  };
}

function requestRow(
  request: ControlRequest,
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): RequestRow {
  const command = request.command;
  const title = CONTROL_TITLES[command._tag];
  const environment = names.environment(request.environmentId);
  const proposer = request.proposer;
  const base = {
    key: request.requestId,
    title,
    proposer:
      proposer._tag === "routine"
        ? `Requested by day dream on ${environment}`
        : `Requested by ${PROVIDER_DISPLAY_NAMES[proposer.driver] ?? proposer.driver} in ${names.destination({ _tag: "thread", environmentId: request.environmentId, threadId: proposer.threadId })}`,
    reject: named(
      `Reject: ${title}`,
      control("Reject", {
        _tag: "decide-control-request",
        requestId: request.requestId,
        decision: "reject",
      }),
    ),
  };
  const review = (description: string, query: AccountQuery): RequestRow => ({
    ...base,
    description,
    review: named(`Review: ${title}`, { kind: "query", label: "Review", query, request }),
    approve: null,
  });
  switch (command._tag) {
    case "delete-scope":
      return review("Review the current deletion scope and affected records before you approve.", {
        _tag: "deletion-preview",
        scope: command.scope,
      });
    case "forget-memory":
      return review("Review the memory and what else it affects before you approve.", {
        _tag: "forget-preview",
        record: command.record,
      });
    case "decide-proposal":
      return review(
        `Review the current plan proposal for ${names.project(command.sharedProjectId)} before you approve.`,
        { _tag: "record", recordId: command.proposal.recordId },
      );
    case "resolve-review":
      return review("Review the current suggestion before you approve.", {
        _tag: "record",
        recordId: command.reviewItem.recordId,
      });
    case "authorize-import": {
      const root = data.overview.controls.providerRoots.find(
        (item) => item.rootId === command.rootId && item.state === "active",
      );
      return root === undefined
        ? {
            ...base,
            description: "This folder is no longer approved. Reject this request.",
            review: null,
            approve: null,
          }
        : {
            ...base,
            description:
              "Review files opens your own import from this folder. After you import, reject this request.",
            review: named(`Review files: ${title}`, { kind: "scan", label: "Review files", root }),
            approve: null,
          };
    }
    case "decide-control-request":
      return {
        ...base,
        description: "This request asks to decide another request. Decide that request yourself.",
        review: null,
        approve: null,
      };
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
    case "set-provider-root": {
      const description = describeCommand(command, data, names);
      return {
        ...base,
        description,
        review: null,
        approve: named(
          `Approve: ${title}`,
          control(
            "Approve",
            { _tag: "decide-control-request", requestId: request.requestId, decision: "accept" },
            description,
          ),
        ),
      };
    }
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

function describeCommand(
  command: DirectCommand,
  data: SharedContextAccountData,
  names: Names,
): string {
  switch (command._tag) {
    case "enable-shared-context":
      return `Turn on a private account archive with a ${command.limitBytes / mib} MiB limit.`;
    case "set-storage-limit":
      return `Set the archive limit to ${command.limitBytes / mib} MiB. Existing history stays.`;
    case "create-shared-project":
      return `Create the shared project “${command.name}”. It stays after you create it.`;
    case "confirm-project-link":
      return `Link ${names.checkout(command.environmentId, command.localProjectId)} on ${names.environment(command.environmentId)} to ${names.project(command.sharedProjectId)}.`;
    case "set-work-scope": {
      const checkout = `${names.checkout(command.environmentId, command.localProjectId)} on ${names.environment(command.environmentId)}`;
      if (command.workScopeId === null)
        return `Clear the selected task for ${checkout}. Automatic exact-branch matching returns.`;
      const snapshot = data.records.find(
        (item) =>
          item.body._tag === "working-snapshot" &&
          item.body.workScope.workScopeId === command.workScopeId,
      );
      return `Select ${snapshot?.body._tag === "working-snapshot" ? snapshot.body.workScope.label : "a task"} for ${checkout}.`;
    }
    case "unlink-project":
      return `Unlink ${names.checkout(command.environmentId, command.localProjectId)} on ${names.environment(command.environmentId)}. New capture and brief delivery stop. Retained history stays until you delete it.`;
    case "set-capture":
      return `${command.enabled ? "Resume" : "Pause"} capture for ${command.target._tag === "account" ? "the whole account" : `${names.checkout(command.target.environmentId, command.target.localProjectId)} on ${names.environment(command.target.environmentId)}`}.`;
    case "correct-memory":
      return `Save this memory for ${names.scope(command.scope)}: ${command.statement}`;
    case "reverse-suppression":
      return "Stop excluding this memory and its known evidence. Deleted history stays deleted.";
    case "set-routine":
      return `${command.enabled ? "Enable" : "Disable"} day dream at ${command.schedule.localTime} · ${command.schedule.timeZone}. ${command.profile === null ? "No model selected." : `Model: ${modelName(command.profile)}. ${limitsText(command.profile)}`}`;
    case "request-run-now":
      return "Run day dream now. It joins or waits for an eligible shared run.";
    case "set-exposure":
      return command.enabled
        ? `Turn sharing on for ${names.destination(command.target)}. It can then receive eligible shared context from your account archive.`
        : `Turn sharing off for ${names.destination(command.target)}.`;
    case "set-provider-root":
      return command.enabled
        ? `Approve the folder “${command.originLabel}” on ${names.environment(command.environmentId)}: ${command.canonicalPath}. CoCode scans only the folder you approve.`
        : `Revoke the folder “${command.originLabel}” on ${names.environment(command.environmentId)}: ${command.canonicalPath}.`;
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}

function paging<Cursor>(subject: string, rows: number, next: Cursor | null): Paging<Cursor> | null {
  if (rows === 0 && next === null) return null;
  return {
    first: { label: "First", name: `First page of ${subject}` },
    next: next === null ? null : { label: "Next", name: `Next page of ${subject}`, after: next },
  };
}

type MemoryTarget =
  | { readonly kind: "new" }
  | { readonly kind: "project"; readonly sharedProjectId: SharedProjectId }
  | {
      readonly kind: "replace";
      readonly scope: RecordScope;
      readonly statement: string;
      readonly supersedes: RecordRef;
    };

function memoryForm(target: MemoryTarget, data: SharedContextAccountData): PanelForm {
  const base = {
    description: "Your memory takes priority over generated suggestions in its scope.",
    submitLabel: "Save memory",
  };
  switch (target.kind) {
    case "new": {
      const projects = data.overview.sharedProjects;
      return {
        ...base,
        title: "Add a memory",
        fields: [
          field("statement", "Memory", "", "multiline"),
          choice(
            "scope",
            "Applies to",
            [
              { value: "personal", label: "Personal" },
              ...projects.map((project) => ({
                value: `project:${project.sharedProjectId}`,
                label: project.name,
              })),
            ],
            "personal",
          ),
        ],
        command: (values) => ({
          _tag: "correct-memory",
          scope:
            values.scope === "personal"
              ? { _tag: "personal" }
              : {
                  _tag: "project",
                  sharedProjectId: projects.find(
                    (project) => `project:${project.sharedProjectId}` === values.scope,
                  )?.sharedProjectId,
                },
          statement: values.statement,
          supersedes: null,
        }),
      };
    }
    case "project":
      return {
        ...base,
        title: "Add a project memory",
        fields: [field("statement", "Memory", "", "multiline")],
        command: (values) => ({
          _tag: "correct-memory",
          scope: { _tag: "project", sharedProjectId: target.sharedProjectId },
          statement: values.statement,
          supersedes: null,
        }),
      };
    case "replace":
      return {
        ...base,
        title: "Correct this memory",
        fields: [field("statement", "Memory", target.statement, "multiline")],
        command: (values) => ({
          _tag: "correct-memory",
          scope: target.scope,
          statement: values.statement,
          supersedes: target.supersedes,
        }),
      };
    default: {
      const unhandled: never = target;
      return unhandled;
    }
  }
}

function buildRecords(data: SharedContextAccountData, filter: RecordFilter, names: Names): Records {
  const kinds: ReadonlyArray<SharedRecordKind> = RECORD_FILTERS[filter].kinds;
  const rows = data.records
    .filter((record) => kinds.includes(record.body._tag))
    .map((record) => recordRow(record, data, names));
  return {
    title: SECTION_TITLES.records,
    filterName: `${SECTION_TITLES.records} filter`,
    filter,
    filters: Object.keys(RECORD_FILTERS)
      .filter(isRecordFilter)
      .map((value) => ({ value, label: RECORD_FILTERS[value].label })),
    rows,
    empty: rows.length === 0 ? RECORD_EMPTY[filter] : null,
    addMemory: formAction("Add memory", memoryForm({ kind: "new" }, data)),
    paging: paging("memories and plans", rows.length, data.nextRecords),
  };
}

function recordRow(record: SharedRecord, data: SharedContextAccountData, names: Names): RecordRow {
  const body = record.body;
  const provenance = {
    user: "Added by you",
    routine: "From day dream",
    import: "Imported",
  }[record.author._tag];
  const row = (
    kindLabel: string,
    scopeLabel: string,
    text: string,
    tone: Tone,
    decisions: ReadonlyArray<PanelAction>,
    more: ReadonlyArray<PanelAction>,
  ): RecordRow => {
    const title = shorten(text);
    const action = (intent: PanelAction) => named(`${intent.label}: ${title}`, intent);
    return {
      key: record.recordId,
      kind: body._tag,
      kindLabel,
      scopeLabel,
      text,
      provenance,
      tone,
      decisions: decisions.map(action),
      more: more.map(action),
      moreName: `More actions: ${title}`,
    };
  };
  const remove: PanelAction = {
    kind: "delete",
    label: "Delete",
    scope: { _tag: "record", recordId: record.recordId },
  };
  switch (body._tag) {
    case "memory":
      return row(
        "Memory",
        names.scope(body.scope),
        body.claim,
        "neutral",
        [],
        [
          formAction(
            "Correct",
            memoryForm(
              {
                kind: "replace",
                scope: body.scope,
                statement: body.claim,
                supersedes: ref(record),
              },
              data,
            ),
          ),
          { kind: "forget", label: "Forget", record: ref(record) },
          ...body.evidence.map((evidence, index): PanelAction => ({
            kind: "query",
            label: `Evidence ${index + 1}`,
            query: { _tag: "source", sourceUnitId: evidence.sourceUnitId },
          })),
          remove,
        ],
      );
    case "correction":
      return row(
        "Your memory",
        names.scope(body.scope),
        body.statement,
        "info",
        [],
        [
          formAction(
            "Change",
            memoryForm(
              {
                kind: "replace",
                scope: body.scope,
                statement: body.statement,
                supersedes: ref(record),
              },
              data,
            ),
          ),
          remove,
        ],
      );
    case "accepted-plan":
      return row(
        "Accepted plan",
        names.project(body.sharedProjectId),
        body.items.map((item) => item.text).join("\n"),
        "success",
        [],
        [remove],
      );
    case "plan-proposal": {
      const project = names.project(body.sharedProjectId);
      const decide = (decision: "accept" | "reject"): UserControlCommand => ({
        _tag: "decide-proposal",
        proposal: ref(record),
        sharedProjectId: body.sharedProjectId,
        decision,
      });
      const accept = body.baseAccepted === null ? "Accept plan" : "Accept change";
      return row(
        "Plan proposal",
        project,
        body.items.map((item) => item.text).join("\n"),
        "warning",
        [
          control(
            accept,
            decide("accept"),
            `Accept this plan for ${project}? Agents in linked checkouts see the new plan.`,
          ),
          control("Reject", decide("reject")),
        ],
        [],
      );
    }
    case "progress":
      return row(
        "Progress",
        names.project(body.sharedProjectId),
        `${body.planItemKey}: ${body.state === "done" ? "Done" : "In progress"}`,
        "neutral",
        [],
        [remove],
      );
    case "working-snapshot":
      return row(
        "Work snapshot",
        `${names.project(body.workScope.sharedProjectId)} · ${body.workScope.label}`,
        body.gaps.length === 0
          ? body.summary
          : `${body.summary}\n${plural(body.gaps.length, "history gap", "history gaps")}`,
        "neutral",
        [],
        [remove],
      );
    case "review-item": {
      const resolve = (
        resolution: "accept-candidate" | "keep-current" | "dismiss",
      ): UserControlCommand => ({ _tag: "resolve-review", reviewItem: ref(record), resolution });
      return row(
        "Suggestion",
        names.scope(body.scope),
        body.candidate,
        "warning",
        [
          control(
            "Accept",
            resolve("accept-candidate"),
            "Use this suggestion for the displayed scope?",
          ),
          control("Keep current", resolve("keep-current")),
          control("Dismiss", resolve("dismiss")),
        ],
        [],
      );
    }
    default: {
      const unhandled: never = body;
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

function unlinkAction(link: ProjectLink, place: string): RowAction {
  return named(
    `Unlink ${place}`,
    control(
      "Unlink",
      {
        _tag: "unlink-project",
        environmentId: link.environmentId,
        localProjectId: link.localProjectId,
        expectedGeneration: link.generation,
      },
      `Unlink ${place}? New capture and brief delivery stop. Retained history stays until you delete it.`,
    ),
  );
}

function buildProjects(
  data: SharedContextAccountData,
  context: PageContext,
  projects: PanelContext["projects"],
  names: Names,
): Projects {
  const overview = data.overview;
  const shared = overview.sharedProjects;
  const linkForm: PanelForm = {
    title: "Link a project",
    description: "Choose each link yourself. Capture and sharing stay separate controls.",
    submitLabel: "Link project",
    fields: [
      choice(
        "local",
        "Project on an environment",
        projects.map((project) => ({
          value: json([project.environmentId, project.localProjectId]),
          label: `${project.name} · ${names.environment(project.environmentId)}`,
        })),
      ),
      choice(
        "shared",
        "Shared project",
        shared.map((project) => ({ value: project.sharedProjectId, label: project.name })),
      ),
    ],
    command: (values) => {
      const local = projects.find(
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
  const linkRow = (link: ProjectLink): LinkRow => {
    const checkout = names.checkout(link.environmentId, link.localProjectId);
    const environment = names.environment(link.environmentId);
    const place = `${checkout} on ${environment}`;
    const common = {
      key: json([link.environmentId, link.localProjectId]),
      checkout,
      environment,
      path:
        projects.find(
          (item) =>
            item.environmentId === link.environmentId &&
            item.localProjectId === link.localProjectId,
        )?.path ?? null,
    };
    if (link.state !== "active")
      return {
        ...common,
        state: link.state,
        status:
          link.state === "replaced"
            ? { label: "Replaced by a newer link", tone: "neutral" }
            : { label: "Unlinked", tone: "neutral" },
        detail:
          "History from this checkout stays until you delete it. Relink is not available yet.",
      };
    const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
    const snapshot =
      selected === null
        ? undefined
        : data.records.find(
            (item) =>
              item.body._tag === "working-snapshot" &&
              item.body.workScope.sharedProjectId === link.sharedProjectId &&
              item.body.workScope.workScopeId === selected,
          );
    const offline =
      (context.environments.find((item) => item.environmentId === link.environmentId)?.access ??
        "offline") === "offline";
    return {
      ...common,
      state: "active",
      status: link.captureEnabled
        ? { label: "Capture on", tone: "success" }
        : { label: "Capture off", tone: "neutral" },
      detail:
        offline && link.captureEnabled ? `Capture waits for ${environment} to reconnect.` : null,
      capture: {
        checked: link.captureEnabled,
        name: `Capture for ${place}`,
        intent: control(link.captureEnabled ? "Pause capture" : "Turn on capture", {
          _tag: "set-capture",
          target: {
            _tag: "link",
            environmentId: link.environmentId,
            localProjectId: link.localProjectId,
          },
          enabled: !link.captureEnabled,
        }),
      },
      workScope: {
        label:
          selected === null
            ? "Work scope: automatic exact-branch matching"
            : snapshot?.body._tag === "working-snapshot"
              ? `Work scope: ${snapshot.body.workScope.label}`
              : "Work scope: selected task",
        choose: named(`Choose work scope for ${place}`, {
          kind: "work-scope",
          label: "Choose work scope",
          link,
          after: null,
        }),
        clear:
          selected === null
            ? null
            : named(
                `Clear work selection for ${place}`,
                control(
                  "Clear work selection",
                  {
                    _tag: "set-work-scope",
                    environmentId: link.environmentId,
                    localProjectId: link.localProjectId,
                    expectedGeneration: link.generation,
                    workScopeId: null,
                  },
                  "Clear this task choice? Automatic matching attaches only one exact branch match. Missing or ambiguous branches keep project context.",
                ),
              ),
      },
      unlink: unlinkAction(link, place),
      moreName: `More actions: ${place}`,
    };
  };
  return {
    title: SECTION_TITLES.projects,
    meaning: "A shared project collects memories and plans from the checkouts you link to it.",
    create: formAction("Create shared project", {
      title: "Create a shared project",
      description:
        "A shared project stays after you create it. You cannot rename or remove it yet. Link each project you want to share yourself.",
      submitLabel: "Create project",
      fields: [field("name", "Name")],
      command: (values) => ({ _tag: "create-shared-project", name: values.name }),
    }),
    link:
      shared.length === 0 || projects.length === 0 ? null : formAction("Link project", linkForm),
    linkHint:
      shared.length === 0
        ? "Create a shared project first."
        : projects.length === 0
          ? "Open a project on one of your environments first."
          : null,
    rows: shared.map((project) => {
      const links = overview.links.filter(
        (link) => link.sharedProjectId === project.sharedProjectId,
      );
      const active = links.filter((link) => link.state === "active").length;
      return {
        key: project.sharedProjectId,
        name: project.name,
        summary:
          active === 0
            ? "No linked checkouts"
            : plural(active, "linked checkout", "linked checkouts"),
        moreName: `More actions: ${project.name}`,
        links: links.map(linkRow),
        addMemory: named(
          `Add memory to ${project.name}`,
          formAction(
            "Add memory",
            memoryForm({ kind: "project", sharedProjectId: project.sharedProjectId }, data),
          ),
        ),
        deleteHistory: named(`Delete history of ${project.name}`, {
          kind: "delete",
          label: "Delete project history",
          scope: { _tag: "shared-project", sharedProjectId: project.sharedProjectId },
        }),
      };
    }),
    empty: shared.length === 0 ? "No shared projects yet." : null,
  };
}

function destinationRow(
  target: ExposureTarget,
  title: string,
  environments: ReadonlyArray<PageEnvironment>,
  enabled: boolean,
): DestinationRow {
  const environment = environmentLabel(environments, target.environmentId);
  const place = `“${title}” on ${environment}`;
  return {
    key: exposureKey(target),
    kind: target._tag,
    kindLabel: target._tag === "thread" ? "Thread" : "Scheduled task",
    label: title,
    environment,
    status: enabled
      ? { label: "Receives context", tone: "success" }
      : { label: "Not shared", tone: "neutral" },
    sharing: {
      checked: enabled,
      name: `Sharing for ${place}`,
      intent: control(
        enabled ? "Turn sharing off" : "Turn sharing on",
        { _tag: "set-exposure", target, enabled: !enabled },
        enabled
          ? undefined
          : `Turn sharing on for ${place}? It can then receive eligible shared context from your account archive.`,
      ),
    },
  };
}

function buildDestinations(
  data: SharedContextAccountData,
  context: PageContext,
  names: Names,
): Destinations {
  const rows = data.overview.controls.exposures.map((exposure) =>
    destinationRow(
      exposure.target,
      names.title(exposure.target),
      context.environments,
      exposure.enabled,
    ),
  );
  return {
    title: SECTION_TITLES.destinations,
    meaning: "Threads and scheduled tasks receive shared context only after you turn sharing on.",
    add: "Add destination",
    rows,
    empty:
      rows.length === 0
        ? "No destinations. Add a thread or scheduled task to share context with it."
        : null,
  };
}

export function chooseDestinations(input: {
  readonly candidates: ReadonlyArray<DestinationCandidate>;
  readonly environments: ReadonlyArray<PageEnvironment>;
  readonly exposures: ReadonlyArray<ExposureGrant>;
  readonly query: string;
  readonly cap: number;
}): DestinationChoices {
  const query = input.query.trim();
  const needle = query.toLowerCase();
  const matches = input.candidates.filter(
    (candidate) =>
      candidate.title.toLowerCase().includes(needle) ||
      environmentLabel(input.environments, candidate.target.environmentId)
        .toLowerCase()
        .includes(needle),
  );
  if (matches.length === 0)
    return {
      groups: [],
      more: null,
      empty:
        input.candidates.length === 0
          ? "No threads or scheduled tasks yet."
          : `No thread or scheduled task matches “${query}”.`,
    };
  const receiving = new Set(
    input.exposures
      .filter((exposure) => exposure.enabled)
      .map((exposure) => exposureKey(exposure.target)),
  );
  const groups = new Map<EnvironmentId, DestinationRow[]>();
  for (const candidate of matches.slice(0, input.cap)) {
    const options = groups.get(candidate.target.environmentId) ?? [];
    options.push(
      destinationRow(
        candidate.target,
        destinationLabel(candidate.target, candidate.title),
        input.environments,
        receiving.has(exposureKey(candidate.target)),
      ),
    );
    groups.set(candidate.target.environmentId, options);
  }
  return {
    groups: [...groups].map(([environmentId, options]) => ({
      environmentId,
      label: environmentLabel(input.environments, environmentId),
      options,
    })),
    more:
      matches.length > input.cap
        ? `${matches.length - input.cap} more. Search to narrow the list.`
        : null,
    empty: null,
  };
}

function folderForm(kind: ProviderRootKind, environments: ReadonlyArray<PanelChoice>): PanelAction {
  const source = { claude: "Claude", codex: "Codex", configured: "Markdown" }[kind];
  const contents =
    kind === "configured"
      ? choice(
          "markdownKind",
          "Markdown content",
          [
            { value: "memory", label: "Memory suggestions" },
            { value: "plan", label: "Plan suggestions" },
          ],
          "memory",
        )
      : choice(
          "layout",
          "Folder contents",
          [
            { value: "home", label: `Whole ${source} home` },
            { value: "memory", label: "Memories only" },
            { value: "plans", label: "Plans only" },
          ],
          "home",
        );
  return formAction(`${source} folder`, {
    title: `Approve a ${source} folder`,
    description:
      "CoCode scans only the folder you approve. You review every file before it is imported.",
    submitLabel: "Approve folder",
    fields: [
      choice("environment", "Environment", environments),
      field("path", "Folder path"),
      field("label", "Name"),
      contents,
    ],
    command: (values) => ({
      _tag: "set-provider-root",
      environmentId: values.environment,
      kind,
      canonicalPath: values.path,
      originLabel: values.label,
      ...(kind === "configured"
        ? { layout: "markdown", markdownKind: values.markdownKind }
        : { layout: values.layout }),
      enabled: true,
    }),
  });
}

function buildImports(data: SharedContextAccountData, context: PageContext, names: Names): Imports {
  const overview = data.overview;
  const environmentIds = [
    ...new Set([
      ...overview.environments
        .filter((binding) => binding.state !== "revoked")
        .map((binding) => binding.environmentId),
      ...context.environments.map((environment) => environment.environmentId),
    ]),
  ];
  const environments = environmentIds.map((id) => ({ value: id, label: names.environment(id) }));
  const roots = overview.controls.providerRoots;
  const sourceLabel = (root: ProviderRootGrant) => {
    if (root.kind === "configured")
      return root.markdownKind === "plan"
        ? "Markdown plan suggestions"
        : "Markdown memory suggestions";
    const provider = root.kind === "claude" ? "Claude" : "Codex";
    return root.layout === "memory"
      ? `${provider} memories`
      : root.layout === "plans"
        ? `${provider} plans`
        : `${provider} home`;
  };
  const folderRow = (root: ProviderRootGrant): FolderRow => {
    const title = `${root.originLabel} on ${names.environment(root.environmentId)}`;
    const command = (enabled: boolean): UserControlCommand => ({
      _tag: "set-provider-root",
      environmentId: root.environmentId,
      kind: root.kind,
      canonicalPath: root.canonicalPath,
      originLabel: root.originLabel,
      layout: root.layout,
      markdownKind: root.markdownKind,
      enabled,
    });
    const common = {
      key: root.rootId,
      label: root.originLabel,
      environment: names.environment(root.environmentId),
      path: root.canonicalPath,
      source: sourceLabel(root),
      state: root.state,
      moreName: `More actions: ${title}`,
    };
    return root.state === "active"
      ? {
          ...common,
          status: { label: "Approved", tone: "success" },
          review: {
            ...named(`Review files: ${title}`, { kind: "scan", label: "Review files", root }),
            blocked:
              accessBlocker(context.environments, root.environmentId) ??
              (overview.links.some(
                (link) => link.state === "active" && link.environmentId === root.environmentId,
              )
                ? null
                : `Link a project on ${names.environment(root.environmentId)} before you import.`),
          },
          revoke: named(
            `Revoke: ${title}`,
            control(
              "Revoke folder",
              command(false),
              "Revoke this folder? Pending imports will need a new approval.",
            ),
          ),
          approveAgain: null,
        }
      : {
          ...common,
          status: { label: "Revoked", tone: "neutral" },
          review: null,
          revoke: null,
          approveAgain: named(`Approve again: ${title}`, control("Approve again", command(true))),
        };
  };
  const grantStatus = {
    authorized: { label: "Approved, waiting for upload", tone: "info" },
    uploaded: { label: "Imported", tone: "success" },
    revoked: { label: "Revoked", tone: "neutral" },
  } satisfies Record<ImportGrant["state"], Status>;
  return {
    title: SECTION_TITLES.imports,
    meaning:
      "CoCode scans only the folder you approve. You review every file before it is imported. Imported memories and plans stay suggestions until you review them.",
    addFolder: (["claude", "codex", "configured"] as const).map((kind) =>
      folderForm(kind, environments),
    ),
    folders: roots.map(folderRow),
    grants: data.importGrants.map((grant) => ({
      key: grant.importGrantId,
      project: names.project(grant.sharedProjectId),
      detail: `${plural(grant.selections.length, "selected file", "selected files")} from ${names.environment(grant.environmentId)}`,
      state: grant.state,
      status: grantStatus[grant.state],
    })),
    paging: paging("imports", data.importGrants.length, data.nextImportGrants),
    detectionLimit:
      "CoCode masks credentials it detects before upload. Detection can miss secrets, so check the reviewed text before you approve an import.",
    empty: roots.length === 0 ? "No approved folders." : null,
  };
}

const modelName = (profile: DistillProfile) =>
  `${PROVIDER_DISPLAY_NAMES[profile.driver] ?? profile.driver} · ${profile.model}`;
const limitsText = (profile: DistillProfile) =>
  `Each run: up to ${profile.bounds.maxInputBytes / 1024} KiB input, ${profile.bounds.maxOutputBytes / 1024} KiB output, ${profile.bounds.timeoutMs / 1000} seconds.`;
const sameProfile = (offer: DistillOffer, profile: DistillProfile) =>
  offer.driver === profile.driver &&
  offer.model === profile.model &&
  json(offer.bounds) === json(profile.bounds) &&
  json(offer.qualification) === json(profile.qualification);

function runStatus(state: RunState): Status {
  switch (state._tag) {
    case "pending":
      return {
        label: {
          "routine-disabled": "Waiting: day dream is off",
          "no-profile": "Waiting: no model selected",
          "unqualified-profile": "Waiting: model qualification required",
          "no-eligible-environment": "Waiting for an eligible environment",
          "recovery-hold": "Waiting for account recovery checks",
        }[state.reason],
        tone: "warning",
      };
    case "claimed":
      return { label: "Running on an eligible environment", tone: "info" };
    case "published":
      return { label: "Completed", tone: "success" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function buildDayDream(
  data: SharedContextAccountData,
  context: PageContext,
  environments: Environments,
): DayDream {
  const routine = data.overview.controls.routine;
  const profile = routine.profile;
  const offers = [...context.checks.values()].flatMap((status) =>
    status.availability.kind === "active" &&
    status.availability.accountId === data.overview.accountId
      ? status.distillOffers
      : [],
  );
  const exact = profile !== null && offers.some((offer) => sameProfile(offer, profile));
  const profiles: ReadonlyArray<DistillProfile> = [
    ...offers.map((offer) => ({
      driver: offer.driver,
      model: offer.model,
      bounds: offer.bounds,
      qualification: offer.qualification,
    })),
    ...(profile !== null &&
    profile.qualification !== null &&
    !offers.some((offer) => sameProfile(offer, profile))
      ? [profile]
      : []),
  ];
  const off = (label: string, blocker: string | null): DayDream["status"] => ({
    label,
    tone: blocker === null ? "neutral" : "warning",
    enabled: false,
    blocker,
  });
  const status: DayDream["status"] = routine.enabled
    ? { label: "On", tone: "success", enabled: true, blocker: null }
    : profile === null
      ? off("Off · no model", "Choose a qualified model to turn on day dream.")
      : profile.qualification === null
        ? off("Off · model not qualified", "Choose a qualified model to turn on day dream.")
        : exact
          ? off("Off", null)
          : context.checks.size === 0
            ? off(
                "Off · model not checked",
                "Find qualified models to confirm that the selected model is available.",
              )
            : off(
                "Off · model unavailable",
                "No checked environment offers the selected model. Day dream never falls back to another model.",
              );
  const targets = environments.rows.flatMap((row) =>
    row.binding === "bound" && row.check.kind === "ready"
      ? [{ environmentId: row.key, projectId: row.check.projectId }]
      : [],
  );
  return {
    title: SECTION_TITLES.dayDream,
    meaning: DAY_DREAM_MEANING,
    status,
    schedule: `${routine.schedule.localTime} · ${routine.schedule.timeZone}`,
    model: profile === null ? null : modelName(profile),
    limits: profile === null ? null : limitsText(profile),
    offers:
      context.checks.size === 0
        ? {
            kind: "unchecked",
            hint: "Not checked yet. The check asks each connected environment once.",
          }
        : offers.length === 0
          ? { kind: "none", reason: "No checked environment offers a qualified model." }
          : {
              kind: "available",
              count: offers.length,
              summary: `${plural(offers.length, "qualified model", "qualified models")} found.`,
            },
    findModels: {
      label: "Find qualified models",
      targets,
      skipped: environments.rows.flatMap((row) =>
        row.binding === "relink-required"
          ? [{ environmentId: row.key, reason: `${row.name} needs a relink.` }]
          : row.binding === "bound" && row.check.kind === "blocked"
            ? [{ environmentId: row.key, reason: row.check.reason }]
            : [],
      ),
      blocked:
        targets.length > 0
          ? null
          : environments.rows.length === 0
            ? "Link an environment to your account first."
            : "No connected environment can be checked.",
    },
    edit: formAction("Schedule and model", {
      title: "Day dream schedule",
      description:
        "Day dream needs a qualified model that runs with no tools, no shell and a temporary workspace. It never falls back to another model. A run waits when no eligible environment is online.",
      submitLabel: "Save schedule",
      fields: [
        field("time", "Local time", routine.schedule.localTime, "time"),
        field("zone", "Time zone", routine.schedule.timeZone),
        choice(
          "profile",
          "Model",
          [
            { value: "none", label: "No model" },
            ...profiles.map((item) => ({ value: json(item), label: modelName(item) })),
          ],
          profile === null ? "none" : json(profile),
        ),
      ],
      command: (values) => ({
        _tag: "set-routine",
        enabled: routine.enabled && values.profile !== "none",
        schedule: { localTime: values.time, timeZone: values.zone },
        profile: profiles.find((item) => json(item) === values.profile) ?? null,
      }),
    }),
    enable:
      routine.enabled || !exact
        ? null
        : control(
            "Enable day dream",
            { _tag: "set-routine", enabled: true, schedule: routine.schedule, profile },
            "Enable day dream with this exact model and its limits? Day dream never falls back to another model.",
          ),
    disable: routine.enabled
      ? control("Disable day dream", {
          _tag: "set-routine",
          enabled: false,
          schedule: routine.schedule,
          profile,
        })
      : null,
    runNow: routine.enabled
      ? control(
          "Run now",
          { _tag: "request-run-now", purpose: "day-dream" },
          "Run day dream now? It joins or waits for an eligible shared run.",
        )
      : null,
    runs: data.overview.runs.map((run) => ({
      key: run.runId,
      title: `Run ${run.dueKey}`,
      status: runStatus(run.state),
      detail: `${plural(run.inputCount, "input", "inputs")} · ${plural(run.joinedRequests, "joined request", "joined requests")}`,
      outcomes: named(`Input outcomes: Run ${run.dueKey}`, {
        kind: "query",
        label: "Input outcomes",
        query: { _tag: "run", runId: run.runId },
      }),
    })),
  };
}

function localCheck(
  status: SharedContextStatusResult | undefined,
  accountId: AccountId,
  name: string,
  blocked: string | null,
): LocalCheck {
  if (status === undefined) return { kind: "unchecked" };
  const uploads = status.uploads;
  const held = uploads.held.map((item) => ({ reason: item.reason, count: item.count }));
  const checked = (
    label: string,
    tone: Tone,
    detail: string,
    clearHeld: ClearHeld | null = null,
  ): LocalCheck => ({ kind: "checked", status: { label, tone }, detail, held, clearHeld });
  const availability = status.availability;
  switch (availability.kind) {
    case "signed-out":
      return checked(
        "Not linked to an account",
        "warning",
        "This environment is not linked to an account.",
      );
    case "relink-required":
      return checked(
        "Needs relink",
        "warning",
        "This environment must be linked again before it shares new work. Relink is not available yet.",
      );
    case "held":
      return checked(
        "Local data held",
        "warning",
        `Local shared data is held: ${availability.reason}. Clearing it discards pending uploads. Cloud history stays.`,
        {
          label: "Clear held data",
          name: `Clear held data on ${name}`,
          confirmation: `Clear held local data on ${name}? Pending uploads are discarded. Cloud history stays.`,
          accountId: availability.accountId,
          blocked,
        },
      );
    case "active": {
      if (availability.accountId !== accountId)
        return checked(
          "Linked to another account",
          "warning",
          "This environment shares with a different account.",
        );
      const mode = {
        "snapshot-needed": { label: "Preparing account history", tone: "info" },
        reconciling: { label: "Checking account settings", tone: "info" },
        current: { label: "In sync", tone: "success" },
        "relay-unreachable": { label: "Offline, changes waiting", tone: "warning" },
      } satisfies Record<typeof availability.mode, Status>;
      return checked(
        mode[availability.mode].label,
        mode[availability.mode].tone,
        `${plural(uploads.pending, "upload", "uploads")} waiting, ${uploads.rejected} rejected, ${held.reduce((sum, item) => sum + item.count, 0)} held.`,
      );
    }
    default: {
      const unhandled: never = availability;
      return unhandled;
    }
  }
}

function buildEnvironments(
  data: SharedContextAccountData,
  context: PageContext,
  projects: PanelContext["projects"],
  names: Names,
): Environments {
  const overview = data.overview;
  const bindingStatus = {
    bound: { label: "Linked", tone: "success" },
    "relink-required": { label: "Needs relink", tone: "warning" },
    revoked: { label: "Revoked", tone: "neutral" },
  } satisfies Record<EnvironmentBindingView["state"], Status>;
  const connection = {
    offline: { label: "Offline", tone: "neutral" },
    "no-settings-access": { label: "Connected without settings access", tone: "warning" },
    "settings-access": { label: "Connected", tone: "success" },
  } satisfies Record<EnvironmentAccess, Status>;
  const rows = overview.environments.map((binding): EnvironmentRow => {
    const id = binding.environmentId;
    const name = names.environment(id);
    const blocked = accessBlocker(context.environments, id);
    const project = projects.find((item) => item.environmentId === id);
    const check: EnvironmentCheck =
      blocked === null && project !== undefined
        ? {
            kind: "ready",
            label: "Check",
            name: `Check ${name}`,
            projectId: project.localProjectId,
          }
        : {
            kind: "blocked",
            label: "Check",
            name: `Check ${name}`,
            reason: blocked ?? `No project on ${name}.`,
          };
    const last = binding.lastSyncedRevision;
    const freshness =
      last === null
        ? "Not synced yet."
        : last >= overview.revision
          ? "In sync with your account."
          : `${plural(overview.revision - last, "account change", "account changes")} behind.`;
    const active = overview.links.filter(
      (link) => link.environmentId === id && link.state === "active",
    );
    const detail = {
      bound: freshness,
      "relink-required": `Relink is not available yet. ${active.length === 0 ? "" : "Unlink its projects to stop new capture. "}${freshness}`,
      revoked: "This environment no longer shares with your account.",
    } satisfies Record<EnvironmentBindingView["state"], string>;
    return {
      key: id,
      name,
      binding: binding.state,
      status: bindingStatus[binding.state],
      connection:
        connection[
          context.environments.find((item) => item.environmentId === id)?.access ?? "offline"
        ],
      detail: detail[binding.state],
      check,
      local: localCheck(context.checks.get(id), overview.accountId, name, blocked),
      unlink:
        binding.state === "relink-required"
          ? active.map((link) =>
              unlinkAction(link, `${names.checkout(id, link.localProjectId)} on ${name}`),
            )
          : [],
    };
  });
  return {
    title: SECTION_TITLES.environments,
    meaning:
      "Account controls work while your environments are offline. Check an environment to see its uploads and held data.",
    rows,
    empty: rows.length === 0 ? "No environment is linked to your account yet." : null,
  };
}

function deletionScope(scope: DeletionScope, names: Names): string {
  switch (scope._tag) {
    case "account-archive":
      return "Account archive";
    case "shared-project":
      return names.project(scope.sharedProjectId);
    case "record":
      return "One shared record";
    case "thread-history":
      return `Thread history of ${names.destination({ _tag: "thread", environmentId: scope.environmentId, threadId: scope.threadId })}`;
    case "source-units":
      return plural(scope.sourceUnitIds.length, "source unit", "source units");
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

function buildHistory(data: SharedContextAccountData, names: Names): History {
  const overview = data.overview;
  const deletionStatus = {
    accepted: { label: "Deletion accepted", tone: "info" },
    "active-store-removed": { label: "Removed from active storage", tone: "info" },
    "cleanup-pending": { label: "Removed, cleanup pending", tone: "warning" },
    purged: { label: "Cleanup complete", tone: "success" },
  } satisfies Record<DeletionState, Status>;
  const forgotten = overview.suppressions.filter((item) => item.state === "active").length;
  const inProgress = overview.deletions.filter((item) => item.state !== "purged").length;
  const parts = [
    forgotten === 0 ? null : plural(forgotten, "forgotten memory", "forgotten memories"),
    inProgress === 0 ? null : `${plural(inProgress, "deletion", "deletions")} in progress`,
  ].filter((part) => part !== null);
  return {
    title: SECTION_TITLES.history,
    summary: parts.length === 0 ? "Nothing forgotten or being deleted" : parts.join(" · "),
    suppressions: overview.suppressions.map((suppression, index) => {
      const title = `Forgotten memory ${index + 1}`;
      const active = suppression.state === "active";
      return {
        key: suppression.suppressionId,
        title,
        detail: `${plural(suppression.units.length, "supporting source unit", "supporting source units")} excluded from automatic use.`,
        state: suppression.state,
        status: active
          ? { label: "Excluded from automatic use", tone: "warning" }
          : { label: "Forgetting undone", tone: "neutral" },
        view: active
          ? named(`View: ${title}`, {
              kind: "query",
              label: "View",
              query: { _tag: "record", recordId: suppression.record.recordId },
            })
          : null,
        undo: active
          ? named(
              `Undo: ${title}`,
              control(
                "Undo",
                {
                  _tag: "reverse-suppression",
                  suppressionId: suppression.suppressionId,
                  expectedChangedAt: suppression.changedAt,
                },
                "Stop excluding this memory and its known evidence from automatic use? Deleted history stays deleted.",
              ),
            )
          : null,
      };
    }),
    deletions: overview.deletions.map((deletion) => ({
      key: deletion.deletionId,
      scope: deletionScope(deletion.scope, names),
      state: deletion.state,
      status: deletionStatus[deletion.state],
    })),
    deleteArchive: {
      kind: "delete",
      label: "Delete account archive",
      scope: { _tag: "account-archive" },
    },
    deleteArchiveDetail:
      "Removes all shared history from your account after a preview. Local provider history on your environments stays.",
  };
}
