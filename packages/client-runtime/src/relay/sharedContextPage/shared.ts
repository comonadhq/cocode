import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type {
  EnvironmentBindingView,
  ExposureTarget,
  ProjectLink,
  RecordScope,
  SharedProjectId,
} from "@cocode/contracts/sharedContext";
import type {
  SharedContextPreviewEntry,
  SharedContextUnavailableReason,
} from "@cocode/contracts/sharedContextRpc";
import { mSource, msg } from "gt-i18n";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import { UNAVAILABLE_REASONS, type ImportPreview } from "../sharedContextLocal.ts";
import {
  formatMib,
  json,
  mib,
  plural,
  recordScopeName,
  topicLabel,
  type PanelAction,
  type PanelContext,
  type PanelForm,
} from "../sharedContextPanel.ts";
import type { ListState, SharedContextAccountData } from "../sharedContextState.ts";
import type { ListView, PageContext, Paging, RowAction, SectionKey } from "./model.ts";

export type Reach = "not-connected" | "no-settings-access" | "settings-access";

const SHARED_CONTEXT = "Shared context";

export const SECTION_TITLES = {
  summary: SHARED_CONTEXT,
  attention: "Needs your review",
  records: "Memories and plans",
  projects: "Shared projects",
  destinations: "Where context goes",
  imports: "Imports",
  dayDream: "Day dream",
  environments: "Environments",
  history: "History and deletion",
} satisfies Record<SectionKey, string>;

const isSectionKey = (value: string): value is SectionKey => value in SECTION_TITLES;

export const SECTION_ORDER: ReadonlyArray<SectionKey> =
  Object.keys(SECTION_TITLES).filter(isSectionKey);

type SkippedOutcome = Exclude<ImportPreview["outcomes"][number]["kind"], "artifact">;

const SKIPPED_OUTCOMES = {
  limit: "Scan limit reached",
  unreadable: "Could not read",
  unsupported: "Unsupported format",
  excluded: "Excluded",
} satisfies Record<SkippedOutcome, string>;

export const LABELS = {
  page: SHARED_CONTEXT,
  manage: "Manage shared context",
  notOnAccount: "This environment is not linked to your account, so it cannot use shared context.",
  signIn: "Sign in",
  refresh: "Refresh shared context",
  checked: (time: string) => `Checked ${time}`,
  checking: "Checking…",
  checkingModels: "Checking models…",
  checkedModels: "Models on checked environments",
  currentMemory: "Current memory",
  currentMemoryFailed: "Current memory could not load.",
  filterFailed: "This filter could not load. Try again or choose another filter.",
  cancel: "Cancel",
  close: "Close",
  previous: "Previous",
  next: "Next",
  pageOf: (page: number, pages: number) => `${page} / ${pages}`,
  search: "Search threads and scheduled tasks",
  dayDreamModel: {
    web: "Change it in Settings → Threads → Text generation model. Project overrides do not apply.",
    mobile:
      "This app has no model picker. Change it on web or desktop in Settings → Threads → Text generation model.",
  },
  clearSearch: "Clear search",
  importReview: {
    title: (folder: string) => `Review import · ${folder}`,
    detail: msg(
      "Files stay local until you approve this exact selection. Check reviewed text for secrets. Imported memories and plans stay suggestions.",
    ),
    chooseProject: "Choose a linked project",
    noProject: "Link a project in this environment before importing.",
    build: "Build preview",
    scanFailed: "This folder could not be reviewed. Check the environment and its settings access.",
    unavailable: (reason: SharedContextUnavailableReason) =>
      `Review is unavailable. ${UNAVAILABLE_REASONS[reason]}`,
    readFailed: "Reviewed content could not be loaded. Try again.",
    volume: (preview: Pick<ImportPreview, "volume" | "coverage">) =>
      `${plural(preview.volume.contentFilesRead, "file", "files")} read for review · ${formatBytes(preview.volume.reviewedBytes)} · ${preview.coverage === "partial" ? "Partial coverage" : "Scan complete"}`,
    omitted: (preview: ImportPreview) =>
      `${preview.omittedEntries} preview entries and ${preview.omittedOutcomes} outcomes could not fit. Use a smaller folder for a fuller review.`,
    skipped: (path: string, kind: SkippedOutcome) => `${path}: ${SKIPPED_OUTCOMES[kind]}`,
    previousOutcomes: "Previous outcomes",
    nextOutcomes: "Next outcomes",
    select: (path: string) => `Select ${path}`,
    entry: (entry: SharedContextPreviewEntry) =>
      `${entry.sourceKind === "unsupported" ? "Unsupported" : `${entry.sourceKind.replaceAll("-", " ")} source`} · ${plural(entry.masking.length, "masked range", "masked ranges")}`,
    readText: msg("Read reviewed text"),
    firstItem: "First entry number",
    lastItem: "Last entry number",
    previousRanges: "Previous ranges",
    nextRanges: "Next ranges",
    previousFiles: "Previous files",
    nextFiles: "Next files",
    scanNext: "Scan next batch",
    reviewedText: (path: string) => `Reviewed text · ${path}`,
    reviewedTextName: "Immutable reviewed import text",
    previousText: msg("Previous text"),
    nextText: msg("Next text"),
    approve: "Approve selected import",
  },
} as const;

export const CAPTURE_UPLOADS =
  "Capture uploads conversation and tool output from linked checkouts to your private archive. It masks credentials that it detects, but it can miss some secrets.";

export const moveLinkText = (place: string, from: string, to: string) =>
  `Move ${place} from ${from} to ${to}? Capture turns off until you turn it on again.`;

export const NO_ACCOUNT_ENVIRONMENT = "Link an environment to your account first.";

export const accountEnvironmentIds = (
  bindings: ReadonlyArray<EnvironmentBindingView>,
): ReadonlySet<EnvironmentId> =>
  new Set(
    bindings
      .filter((binding) => binding.state !== "revoked")
      .map((binding) => binding.environmentId),
  );

export const LIMIT_PROMISE =
  "History stays until you delete it. Reaching the limit pauses uploads. It removes nothing.";

export const shorten = (text: string) => {
  const line = text.split("\n")[0] ?? text;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

export const formatBytes = (bytes: number) => {
  const kib = Math.ceil(bytes / 1024);
  return kib * 1024 < mib ? `${kib} KB` : `${formatMib(bytes)} MB`;
};

export { plural };
export const formAction = (label: string, form: PanelForm): PanelAction => ({
  kind: "form",
  label,
  form,
});
export const named = (name: string, intent: PanelAction): RowAction => ({ name, intent });
export const destinationLabel = (
  target: ExposureTarget,
  title: string | null,
  connected = true,
) => {
  if (title === null)
    return connected
      ? target._tag === "thread"
        ? msg("Unknown thread")
        : msg("Unknown scheduled task")
      : target._tag === "thread"
        ? msg("Thread (not connected)")
        : msg("Scheduled task (not connected)");
  return title.trim() === ""
    ? target._tag === "thread"
      ? msg("Untitled thread")
      : msg("Untitled scheduled task")
    : title;
};

export const environmentLabel = (
  environments: ReadonlyArray<EnvironmentAccess>,
  id: EnvironmentId,
) =>
  environments.find((item) => item.environmentId === id)?.name ??
  `Unknown environment · ${id.slice(0, 8)}`;

export function reach(environments: ReadonlyArray<EnvironmentAccess>, id: EnvironmentId): Reach {
  const environment = environments.find((item) => item.environmentId === id);
  if (environment === undefined || !environment.connected) return "not-connected";
  return environment.canWriteSettings ? "settings-access" : "no-settings-access";
}

export function accessBlocker(environments: ReadonlyArray<EnvironmentAccess>, id: EnvironmentId) {
  const name = environmentLabel(environments, id);
  const access = reach(environments, id);
  switch (access) {
    case "not-connected":
      return mSource(msg`Connect to ${{ name }} from this device first.`);
    case "no-settings-access":
      return mSource(msg`Connect to ${{ name }} with settings access first.`);
    case "settings-access":
      return null;
    default: {
      const unhandled: never = access;
      return unhandled;
    }
  }
}

export function importBlocker(
  environments: ReadonlyArray<EnvironmentAccess>,
  links: ReadonlyArray<ProjectLink>,
  id: EnvironmentId,
) {
  return (
    accessBlocker(environments, id) ??
    (links.some((link) => link.state === "active" && link.environmentId === id)
      ? null
      : mSource(
          msg`Link a project on ${{ name: environmentLabel(environments, id) }} before you import.`,
        ))
  );
}

export function knownProjects(context: PageContext): PanelContext["projects"] {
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

export function namesFor(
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
    )?.name ??
    (reach(context.environments, environmentId) === "not-connected"
      ? "Project (not connected)"
      : "Unknown project");
  const title = (target: ExposureTarget) =>
    destinationLabel(
      target,
      context.destination(target)?.title ?? null,
      reach(context.environments, target.environmentId) !== "not-connected",
    );
  const destination = (target: ExposureTarget) =>
    `“${title(target)}” on ${environment(target.environmentId)}`;
  const scope = (value: RecordScope) =>
    recordScopeName(value, project, (id) => topicLabel(data, id));
  return { environment, project, checkout, title, destination, scope };
}
export type Names = ReturnType<typeof namesFor>;

export function listView(state: ListState, subject: string): ListView {
  switch (state.kind) {
    case "loaded":
      return { kind: "loaded" };
    case "loading":
      return { kind: "loading", title: mSource(msg`Loading ${{ subject }}…`) };
    case "failed":
      return {
        kind: "failed",
        title: mSource(msg`Could not load ${{ subject }}`),
        detail: state.message,
        retry: "Try again",
        retrying: false,
      };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export function paging<Cursor>(
  subject: string,
  after: Cursor | null,
  next: Cursor | null,
): Paging<Cursor> | null {
  if (after === null && next === null) return null;
  return {
    first: after === null ? null : { label: msg("First"), name: `First page of ${subject}` },
    next:
      next === null ? null : { label: msg("Next"), name: `Next page of ${subject}`, after: next },
  };
}
