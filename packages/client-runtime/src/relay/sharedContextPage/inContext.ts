import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@cocode/contracts/baseSchemas";
import type {
  AccountId,
  AccountOverview,
  DeletionScope,
  ExposureTarget,
  ProjectLink,
} from "@cocode/contracts/sharedContext";
import type {
  SharedContextLocalDeletionResult,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-i18n";
import type { CachedCheck } from "../sharedContextAccountCache.ts";
import type { EnvironmentAccess, Intent } from "../sharedContextFlow.ts";
import {
  choice,
  control,
  currentWorkSelection,
  field,
  renameProjectForm,
  type PanelAction,
  type PanelForm,
} from "../sharedContextPanel.ts";
import type {
  SharedContextAccountData,
  SharedContextAccountOverview,
  SharedContextAccountView,
  SharedContextPageView,
} from "../sharedContextState.ts";
import { deriveEnvironmentSync } from "./environments.ts";
import type { EnvironmentSync, RowAction, SectionKey, Status, Toggle } from "./model.ts";
import { unlinkAction } from "./projects.ts";
import { memoryForm } from "./records.ts";
import {
  CAPTURE_UPLOADS,
  SECTION_TITLES,
  accountEnvironmentIds,
  environmentLabel,
  formAction,
  named,
} from "./shared.ts";
import { PAGE_VIEW_ORDER, PAGE_VIEWS, type PageView, type SectionFocus } from "./views.ts";
import { THREAD_CAPTURE_COPY, VOCABULARY, topicLabel } from "./vocabulary.ts";

export interface ThreadTarget {
  readonly latestRunId?: RunId | null | undefined;
  readonly branch?: string | null | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly guestShareExpiresAt: string | null | undefined;
}

export type ThreadCaptureState =
  | { readonly kind: "unsupported" }
  | { readonly kind: "on" }
  | { readonly kind: "off"; readonly local: "confirmed" | "unconfirmed" };

export type GuestShareState = "active" | "inactive" | "unknown";

export const isGuestShareActive = (
  guestShareExpiresAt: string | null | undefined,
  now: DateTime.Utc,
): GuestShareState => {
  if (guestShareExpiresAt === undefined) return "unknown";
  if (guestShareExpiresAt === null) return "inactive";
  const expiresMs = Date.parse(guestShareExpiresAt);
  if (!Number.isFinite(expiresMs)) return "unknown";
  return expiresMs > DateTime.toEpochMillis(now) ? "active" : "inactive";
};

export const guestShareRemainingMs = (
  guestShareExpiresAt: string | null | undefined,
  now: DateTime.Utc,
): number | null => {
  if (typeof guestShareExpiresAt !== "string") return null;
  const expiresMs = Date.parse(guestShareExpiresAt);
  if (!Number.isFinite(expiresMs)) return null;
  const remaining = expiresMs - DateTime.toEpochMillis(now);
  return remaining > 0 ? remaining : null;
};

export const threadCaptureState = (input: {
  readonly overview: AccountOverview;
  readonly thread: Pick<ThreadTarget, "environmentId" | "threadId">;
  readonly status: SharedContextStatusResult | null;
  readonly bindingId?: string | null;
}): ThreadCaptureState => {
  // Check active exclusions before capabilities so flag rollback never reports "Capture on" for an excluded thread.
  const exclusion = input.overview.excludedThreads?.find(
    (row) =>
      row.environmentId === input.thread.environmentId && row.threadId === input.thread.threadId,
  );
  if (exclusion === undefined) {
    return input.overview.capabilities?.threadCaptureExclusion === true
      ? { kind: "on" }
      : { kind: "unsupported" };
  }
  const binding = input.overview.environments.find(
    (item) => item.environmentId === input.thread.environmentId,
  );
  if (binding?.state !== "bound") return { kind: "off", local: "unconfirmed" };
  const status = input.status;
  const applied = status?.threadCapture;
  const bindingMatches =
    binding.bindingId === undefined
      ? true
      : applied?.bindingId !== undefined
        ? applied.bindingId === binding.bindingId &&
          (input.bindingId === undefined ||
            input.bindingId === null ||
            input.bindingId === binding.bindingId)
        : false;
  const confirmed =
    status !== null &&
    status.availability.kind === "active" &&
    status.availability.accountId === input.overview.accountId &&
    applied !== undefined &&
    applied.threadId === input.thread.threadId &&
    applied.excluded &&
    applied.appliedAt >= exclusion.excludedAt &&
    bindingMatches;
  return { kind: "off", local: confirmed ? "confirmed" : "unconfirmed" };
};

export type LocalDeletionTarget =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | {
      readonly kind: "project";
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    };

export type LocalDeletionAnswer =
  | { readonly kind: "answered"; readonly result: SharedContextLocalDeletionResult }
  | { readonly kind: "unavailable" };

export type LocalDeletionNotice =
  | { readonly kind: "none" }
  | {
      readonly kind: "retained";
      readonly text: string;
      readonly deleteHistory: ReadonlyArray<DeletionScope>;
    }
  | { readonly kind: "neutral"; readonly text: string };

const RETAINED_TEXT = "This shared history stays in your account archive.";
const NEUTRAL_TEXT =
  "Shared history can stay in your account archive. Manage it under Devices and sync, History.";

export const localDeletionNotice = (
  target: LocalDeletionTarget,
  answer: LocalDeletionAnswer,
  expectedAccountId?: AccountId | null,
): LocalDeletionNotice => {
  if (answer.kind === "unavailable") return { kind: "neutral", text: NEUTRAL_TEXT };
  const result = answer.result;
  if (expectedAccountId !== undefined) {
    if (expectedAccountId === null || result.accountId !== expectedAccountId) {
      return { kind: "neutral", text: NEUTRAL_TEXT };
    }
  }
  switch (result.kind) {
    case "no-shared-history":
      // Only an authoritative, verified zero answer suppresses the neutral disclosure (SCO-S2-LOCALDELETE-UNKNOWN).
      if (result.verified !== true) return { kind: "neutral", text: NEUTRAL_TEXT };
      return { kind: "none" };
    case "shared-history-retained": {
      if (target.kind === "project" && result.projects.length === 0) {
        return { kind: "neutral", text: NEUTRAL_TEXT };
      }
      return {
        kind: "retained",
        text: RETAINED_TEXT,
        deleteHistory:
          target.kind === "thread"
            ? [
                {
                  _tag: "thread-history",
                  environmentId: target.environmentId,
                  threadId: target.threadId,
                  throughUnit: null,
                },
              ]
            : result.projects.map((project) => ({
                _tag: "shared-project" as const,
                sharedProjectId: project.sharedProjectId,
              })),
      };
    }
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
};

export interface ThreadControls {
  readonly status: Status;
  readonly delivery: Toggle | null;
  readonly capture: (Toggle & { readonly state: ThreadCaptureState; readonly note: string }) | null;
  readonly guestShare: GuestShareState;
  readonly guestNotice: typeof THREAD_CAPTURE_COPY.guest | null;
  readonly history: RowAction | null;
  readonly manage: { readonly label: string; readonly focus: SectionFocus };
}

export interface ProjectControls {
  readonly status: Status;
  readonly link: RowAction | null;
  readonly rename: RowAction | null;
  readonly unlink: RowAction | null;
  readonly capture: Toggle | null;
  readonly topic: {
    readonly label: string;
    readonly choose: RowAction;
    readonly clear: RowAction | null;
  } | null;
}

export interface EnvironmentControls {
  readonly status: Status;
  readonly sync: EnvironmentSync;
  readonly check: CachedCheck | null;
  readonly clearHeld: { readonly name: string; readonly intent: Intent } | null;
}

export interface SearchEntry {
  readonly id: string;
  readonly label: string;
  readonly keywords: ReadonlyArray<string>;
  readonly focus: SectionFocus;
}

export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly intent: PanelAction | { readonly kind: "open"; readonly view: PageView };
}

export type AccountSurfaceView =
  | SharedContextAccountOverview
  | SharedContextAccountView
  | SharedContextPageView;

const EMPTY_CONTESTED = { kind: "loaded", records: [] } as const;

const accountOverview = (
  account: Extract<AccountSurfaceView, { readonly kind: "ready" }>,
): AccountOverview => ("overview" in account ? account.overview : account.data.overview);

const accountData = (
  account: Extract<AccountSurfaceView, { readonly kind: "ready" }>,
): SharedContextAccountData =>
  "data" in account
    ? account.data
    : {
        overview: account.overview,
        records: [],
        nextRecords: null,
        contestedRecords: EMPTY_CONTESTED,
        importGrants: [],
        nextImportGrants: null,
      };

const inactiveStatus = (account: AccountSurfaceView): Status => {
  switch (account.kind) {
    case "signed-out":
      return { label: msg("Sign in to use shared context"), tone: "neutral" };
    case "loading":
      return { label: msg("Loading shared context…"), tone: "neutral" };
    case "failed":
      return { label: msg("Shared context unavailable"), tone: "error" };
    case "disabled":
      return { label: msg("Shared context off"), tone: "neutral" };
    case "ready":
      return { label: msg("Shared context on"), tone: "success" };
    default: {
      const unhandled: never = account;
      return unhandled;
    }
  }
};

const activeProjectLink = (
  overview: AccountOverview,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): ProjectLink | undefined =>
  overview.links.find(
    (link) =>
      link.state === "active" &&
      link.environmentId === environmentId &&
      link.localProjectId === projectId,
  );

export const threadControls = (input: {
  readonly account: AccountSurfaceView;
  readonly thread: ThreadTarget;
  readonly environments: ReadonlyArray<EnvironmentAccess>;
  readonly status: SharedContextStatusResult | null;
  readonly now: DateTime.Utc;
  readonly bindingId?: string | null;
}): ThreadControls => {
  const guestShare = isGuestShareActive(input.thread.guestShareExpiresAt, input.now);
  const guestNotice = guestShare === "active" ? THREAD_CAPTURE_COPY.guest : null;
  const manage: ThreadControls["manage"] = {
    label: msg("Manage shared context"),
    focus: { view: "overview", section: "records" },
  };
  if (input.account.kind !== "ready") {
    return {
      status: inactiveStatus(input.account),
      delivery: null,
      capture: null,
      guestShare,
      guestNotice,
      history: null,
      manage: {
        label: msg("Manage shared context"),
        focus: { view: "overview", section: "summary" },
      },
    };
  }
  const overview = accountOverview(input.account);
  const link = activeProjectLink(overview, input.thread.environmentId, input.thread.projectId);
  const envBinding = overview.environments.find(
    (item) => item.environmentId === input.thread.environmentId,
  );
  const captureState = threadCaptureState({
    overview,
    thread: input.thread,
    status: input.status,
    ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
  });

  const exposureTarget: ExposureTarget = {
    _tag: "thread",
    environmentId: input.thread.environmentId,
    threadId: input.thread.threadId,
  };
  const grant = overview.controls.exposures.find(
    (item) =>
      item.target._tag === "thread" &&
      item.target.environmentId === input.thread.environmentId &&
      item.target.threadId === input.thread.threadId,
  );
  const deliveryEnabled =
    grant !== undefined ? grant.enabled : link !== undefined && guestShare === "inactive";

  const status: Status =
    link === undefined
      ? { label: msg("Project not linked"), tone: "neutral" }
      : envBinding?.state !== "bound"
        ? { label: msg("Environment needs relink"), tone: "warning" }
        : overview.controls.capturePaused
          ? {
              label:
                captureState.kind === "off"
                  ? msg("Thread excluded · account capture paused")
                  : msg("Account capture paused"),
              tone: "warning",
            }
          : !link.captureEnabled
            ? {
                label:
                  captureState.kind === "off"
                    ? msg("Thread excluded · project capture off")
                    : msg("Project capture off"),
                tone: "neutral",
              }
            : captureState.kind === "off"
              ? {
                  label:
                    captureState.local === "confirmed"
                      ? msg("Capture off for this thread")
                      : msg("Upload paused · confirming on environment"),
                  tone: "warning",
                }
              : { label: msg("Capture on"), tone: "success" };

  const captureNote =
    captureState.kind === "off"
      ? captureState.local === "confirmed"
        ? THREAD_CAPTURE_COPY.off
        : THREAD_CAPTURE_COPY.unconfirmed
      : link === undefined
        ? "Link this project to shared context before new messages can save."
        : overview.controls.capturePaused
          ? "Allowed for this thread, but capture is paused for the whole account."
          : !link.captureEnabled
            ? "Allowed for this thread, but capture is turned off for this project."
            : "New messages in this thread save to your account archive.";

  const canToggleThreadCapture = overview.capabilities?.threadCaptureExclusion === true;
  const capture =
    !canToggleThreadCapture || captureState.kind === "unsupported"
      ? null
      : {
          checked: captureState.kind === "on",
          name: THREAD_CAPTURE_COPY.toggle,
          intent: control(
            captureState.kind === "on"
              ? "Pause capture for this thread"
              : "Allow capture for this thread",
            {
              _tag: "set-thread-capture",
              environmentId: input.thread.environmentId,
              threadId: input.thread.threadId,
              enabled: captureState.kind === "off",
            },
          ),
          state: captureState,
          note: captureNote,
        };

  const delivery: Toggle = {
    checked: deliveryEnabled,
    name: `${VOCABULARY.briefDelivery.term} for this thread`,
    intent: control(
      deliveryEnabled ? "Turn brief delivery off" : "Turn brief delivery on",
      {
        _tag: "set-exposure",
        target: exposureTarget,
        enabled: !deliveryEnabled,
      },
      deliveryEnabled
        ? undefined
        : link === undefined
          ? "Turn brief delivery on for this thread? It receives shared context only after you link its project."
          : guestShare === "active"
            ? "Turn brief delivery on for this guest-shared thread? Project memories can appear in briefs, while guests never receive personal memories."
            : undefined,
    ),
  };

  const history: RowAction = named("Delete thread shared history", {
    kind: "delete",
    label: msg("Delete thread history"),
    scope: {
      _tag: "thread-history",
      environmentId: input.thread.environmentId,
      threadId: input.thread.threadId,
      throughUnit: null,
    },
  });

  return {
    status,
    delivery,
    capture,
    guestShare,
    guestNotice,
    history,
    manage,
  };
};

export const projectControls = (input: {
  readonly account: AccountSurfaceView;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly environments: ReadonlyArray<EnvironmentAccess>;
  readonly localProjectName?: string;
}): ProjectControls => {
  if (input.account.kind !== "ready") {
    return {
      status: inactiveStatus(input.account),
      link: null,
      rename: null,
      unlink: null,
      capture: null,
      topic: null,
    };
  }
  const data = accountData(input.account);
  const overview = data.overview;
  const environment = environmentLabel(input.environments, input.environmentId);
  const projectLabel = input.localProjectName?.trim() || "this project";
  const place = `${projectLabel} on ${environment}`;
  const link = activeProjectLink(overview, input.environmentId, input.projectId);
  const existing = overview.links.find(
    (item) => item.environmentId === input.environmentId && item.localProjectId === input.projectId,
  );
  const accountIds = accountEnvironmentIds(overview.environments);

  if (link === undefined) {
    const canLink = accountIds.has(input.environmentId);
    const linkAction: RowAction | null = !canLink
      ? null
      : overview.sharedProjects.length === 0
        ? named(
            `Create shared project for ${place}`,
            formAction("Create shared project", {
              title: msg("Create a shared project"),
              description: msg(
                "A shared project stays until you use Delete project history, which removes it and unlinks its checkouts.",
              ),
              submitLabel: msg("Create project"),
              fields: [field("name", "Name", input.localProjectName ?? "")],
              command: (values) => ({ _tag: "create-shared-project", name: values.name }),
            }),
          )
        : named(
            `Link ${place} to shared context`,
            formAction("Link project", {
              title: msg("Link project to shared context"),
              description: msg(
                "Choose a shared project. Capture and sharing stay separate controls.",
              ),
              submitLabel: msg("Link project"),
              fields: [
                choice(
                  "shared",
                  "Shared project",
                  overview.sharedProjects.map((project) => ({
                    value: project.sharedProjectId,
                    label: project.name,
                  })),
                  overview.sharedProjects[0]?.sharedProjectId ?? "",
                ),
              ],
              command: (values) => ({
                _tag: "confirm-project-link",
                environmentId: input.environmentId,
                localProjectId: input.projectId,
                sharedProjectId: values.shared,
                expectedGeneration: existing?.generation ?? null,
              }),
            } satisfies PanelForm),
          );
    return {
      status: {
        label: canLink ? msg("Not linked") : msg("Environment not linked"),
        tone: "neutral",
      },
      link: linkAction,
      rename: null,
      unlink: null,
      capture: null,
      topic: null,
    };
  }

  const sharedProject = overview.sharedProjects.find(
    (project) => project.sharedProjectId === link.sharedProjectId,
  );
  const envBinding = overview.environments.find(
    (item) => item.environmentId === input.environmentId,
  );
  const paused = overview.controls.capturePaused;
  const status: Status = !link.captureEnabled
    ? { label: msg("Capture off"), tone: "neutral" }
    : paused
      ? { label: msg("Paused for the whole account"), tone: "warning" }
      : envBinding?.state === "relink-required"
        ? { label: msg("Stopped · environment needs relink"), tone: "warning" }
        : envBinding?.state === "revoked"
          ? { label: msg("Stopped · environment no longer linked"), tone: "warning" }
          : { label: msg("Capture on"), tone: "success" };

  const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
  const capture: Toggle = {
    checked: link.captureEnabled,
    name: `Capture for ${place}`,
    intent: control(
      link.captureEnabled ? "Pause capture" : "Turn on capture",
      {
        _tag: "set-capture",
        target: {
          _tag: "link",
          environmentId: link.environmentId,
          localProjectId: link.localProjectId,
        },
        enabled: !link.captureEnabled,
      },
      link.captureEnabled
        ? undefined
        : `Turn on capture for ${place}? ${paused ? "Capture is paused for the whole account, so it starts only after you resume it. " : ""}${CAPTURE_UPLOADS}`,
    ),
  };

  return {
    status,
    link: null,
    rename:
      overview.capabilities?.renameSharedProject === true && sharedProject !== undefined
        ? named(
            `Rename ${sharedProject.name}`,
            formAction("Rename project", renameProjectForm(sharedProject)),
          )
        : null,
    unlink: unlinkAction(link, place),
    capture,
    topic: {
      label:
        selected === null
          ? msg("Topic: automatic (matches branch)")
          : mSource(msg`Topic: ${{ topic: topicLabel(data, selected) ?? msg("a chosen topic") }}`),
      choose: named(`Choose topic for ${place}`, {
        kind: "work-scope",
        label: msg("Choose topic"),
        link,
        after: null,
      }),
      clear:
        selected === null
          ? null
          : named(
              `Clear topic for ${place}`,
              control(
                "Clear topic",
                {
                  _tag: "set-work-scope",
                  environmentId: link.environmentId,
                  localProjectId: link.localProjectId,
                  expectedGeneration: link.generation,
                  workScopeId: null,
                },
                "Clear the topic? Automatic uses a topic only when exactly one topic matches the branch. Otherwise agents get project context.",
              ),
            ),
    },
  };
};

export const environmentControls = (input: {
  readonly account: AccountSurfaceView;
  readonly environment: EnvironmentAccess;
  readonly check: CachedCheck | null;
}): EnvironmentControls => {
  if (input.account.kind !== "ready") {
    return {
      status: inactiveStatus(input.account),
      sync: { kind: "unknown" },
      check: input.check,
      clearHeld: null,
    };
  }
  const overview = accountOverview(input.account);
  const binding = overview.environments.find(
    (item) => item.environmentId === input.environment.environmentId,
  );
  const matchingCheck =
    input.check !== null &&
    input.check.key.environmentId === input.environment.environmentId &&
    input.check.outcome.kind === "ok"
      ? input.check
      : null;

  if (binding === undefined) {
    return {
      status: { label: msg("Not linked to your account"), tone: "neutral" },
      sync: { kind: "unknown" },
      check: input.check,
      clearHeld: null,
    };
  }

  const sync = deriveEnvironmentSync(
    binding,
    overview,
    matchingCheck?.outcome.kind === "ok" ? matchingCheck.outcome.status : undefined,
    {
      overviewLoadedAt: input.account.checkedAt,
      checkedAt:
        matchingCheck === null
          ? new Map()
          : new Map([[binding.environmentId, matchingCheck.readAt]]),
    },
  );

  const status: Status =
    binding.state === "revoked"
      ? { label: msg("Revoked"), tone: "warning" }
      : binding.state === "relink-required"
        ? { label: msg("Needs relink"), tone: "warning" }
        : sync.kind === "held"
          ? { label: msg("Sync held"), tone: "warning" }
          : sync.kind === "unreachable"
            ? { label: msg("Cannot reach account"), tone: "warning" }
            : sync.kind === "behind"
              ? { label: msg("Syncing"), tone: "info" }
              : sync.kind === "current"
                ? { label: msg("In sync"), tone: "success" }
                : { label: msg("Linked"), tone: "neutral" };

  const heldStatus =
    matchingCheck?.outcome.kind === "ok" &&
    matchingCheck.outcome.status.availability.kind === "held"
      ? matchingCheck.outcome.status.availability
      : null;
  const clearHeld =
    heldStatus !== null &&
    (heldStatus.reason === "revoked" ||
      heldStatus.reason === "relink-required" ||
      heldStatus.reason === "account-switched")
      ? {
          name: `Clear held local data on ${input.environment.name}`,
          intent: {
            kind: "clear-held" as const,
            label: msg("Clear held local data"),
            environmentId: input.environment.environmentId,
            name: input.environment.name,
            accountId: heldStatus.accountId,
            reason: heldStatus.reason,
            confirmed: false,
          },
        }
      : null;

  return {
    status,
    sync,
    check: input.check,
    clearHeld,
  };
};

const SECTION_KEYWORDS: Record<SectionKey, ReadonlyArray<string>> = {
  summary: ["shared context", "capture", "archive limit", "storage", "pause capture", "overview"],
  attention: ["needs your review", "suggestions", "review", "proposals", "requested changes"],
  records: [
    "memories",
    "plans",
    "your memory",
    "add memory",
    "accepted plan",
    "topic",
    "suggestion",
    "forget",
  ],
  projects: [
    "shared projects",
    "link project",
    "unlink project",
    "rename project",
    "topic",
    "capture",
  ],
  imports: ["imports", "approve folder", "claude folder", "codex folder", "markdown"],
  dayDream: ["day dream", "schedule", "run now", "check models", "nightly"],
  environments: ["environments", "devices", "sync", "held data", "relink"],
  destinations: ["where context goes", "brief delivery", "sharing", "guest", "scheduled task"],
  history: [
    "history",
    "deletion",
    "forgotten memories",
    "undo",
    "delete archive",
    "excluded threads",
  ],
};

export const searchEntries = (): ReadonlyArray<SearchEntry> =>
  PAGE_VIEW_ORDER.flatMap((view) =>
    PAGE_VIEWS[view].sections.map((section): SearchEntry => ({
      id: `shared-context:${section}`,
      label:
        section === "summary"
          ? PAGE_VIEWS[view].title
          : `${SECTION_TITLES[section]} · ${PAGE_VIEWS[view].title}`,
      keywords: SECTION_KEYWORDS[section],
      focus: { view, section },
    })),
  );

export const paletteCommands = (account: AccountSurfaceView): ReadonlyArray<PaletteCommand> => {
  const openCommands: Array<PaletteCommand> = PAGE_VIEW_ORDER.map((view) => ({
    id: `shared-context:open:${view}`,
    label:
      view === "overview"
        ? msg("Open Shared context")
        : mSource(msg`Open Shared context: ${{ title: PAGE_VIEWS[view].title }}`),
    intent: { kind: "open", view },
  }));
  if (account.kind !== "ready") return openCommands;
  const data = accountData(account);
  const overview = data.overview;
  const paused = overview.controls.capturePaused;
  return [
    ...openCommands,
    {
      id: "shared-context:add-memory",
      label: msg("Shared context: Add memory"),
      intent: formAction("Add memory", memoryForm({ kind: "new" }, data)),
    },
    {
      id: "shared-context:toggle-capture",
      label: paused ? msg("Shared context: Resume capture") : msg("Shared context: Pause capture"),
      intent: control(
        paused ? "Resume capture" : "Pause capture",
        { _tag: "set-capture", target: { _tag: "account" }, enabled: paused },
        paused ? `Resume capture for the whole account? ${CAPTURE_UPLOADS}` : undefined,
      ),
    },
    {
      id: "shared-context:run-day-dream",
      label: msg("Shared context: Run Day dream now"),
      intent: control("Run Day dream now", { _tag: "request-run-now", purpose: "day-dream" }),
    },
  ];
};

export function projectMemoryCheckKey(
  overview: AccountOverview,
  thread: ThreadTarget,
  access: EnvironmentAccess | undefined,
): string | null {
  const binding = overview.environments.find((env) => env.environmentId === thread.environmentId);
  const link = activeProjectLink(overview, thread.environmentId, thread.projectId);
  if (
    !access?.connected ||
    !access.canWriteSettings ||
    binding?.state !== "bound" ||
    link === undefined
  )
    return null;
  return JSON.stringify([
    overview.accountId,
    overview.revision,
    thread.environmentId,
    thread.projectId,
    thread.threadId,
    thread.guestShareExpiresAt,
    thread.latestRunId,
    thread.branch,
    binding.bindingId,
    link.sharedProjectId,
    link.generation,
  ]);
}

export interface ProjectMemoryReceipt {
  readonly label: string;
  readonly statements: ReadonlyArray<{ readonly key: string; readonly text: string }>;
}

export function projectMemoryDelivery(
  overview: AccountOverview,
  thread: Pick<ThreadTarget, "environmentId" | "projectId" | "threadId" | "latestRunId">,
  status: SharedContextStatusResult | null,
): ProjectMemoryReceipt {
  const empty = (label: string) => ({ label, statements: [] });
  const link = activeProjectLink(overview, thread.environmentId, thread.projectId);
  if (link === undefined) return empty(msg("Project not linked"));
  const binding = overview.environments.find((env) => env.environmentId === thread.environmentId);
  if (
    binding?.state !== "bound" ||
    status === null ||
    status.projectId !== thread.projectId ||
    status.availability.kind !== "active" ||
    status.availability.accountId !== overview.accountId
  )
    return empty(msg("Delivery unavailable"));
  if (status.link.kind !== "linked" || status.link.sharedProjectId !== link.sharedProjectId)
    return empty(msg("Sync pending"));
  const delivery = status.projectMemoryDelivery;
  if (
    delivery === undefined ||
    delivery.threadId !== thread.threadId ||
    (thread.latestRunId !== undefined && delivery.runId !== thread.latestRunId)
  )
    return empty(msg("Delivery unknown"));
  switch (delivery.kind) {
    case "sent": {
      if (
        status.availability.mode !== "current" ||
        status.availability.lastSyncedRevision === null ||
        status.availability.lastSyncedRevision < overview.revision
      )
        return empty(msg("Sync pending"));
      const count = delivery.memories.length;
      return {
        label: count === 1 ? msg("1 memory sent") : mSource(msg`${{ count }} memories sent`),
        statements: delivery.memories.map(({ ref, statement }) => ({
          key: `${ref.recordId}:${ref.revision}`,
          text: statement ?? msg("This revision is no longer available."),
        })),
      };
    }
    case "no-match":
      return empty(msg("No match"));
    case "already-delivered":
      return empty(msg("Already sent in this thread"));
    case "not-sent":
      return empty(msg("No memory sent"));
    case "sync-pending":
      return empty(msg("Sync pending"));
    case "exposure-off":
      return empty(msg("Delivery off"));
    default: {
      const unhandled: never = delivery;
      return unhandled;
    }
  }
}
