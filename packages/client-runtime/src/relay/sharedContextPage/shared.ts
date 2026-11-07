import { PROVIDER_DISPLAY_NAMES, type EnvironmentId, type ProjectId } from "@cocode/contracts";
import type {
  DistillProfile,
  ExposureTarget,
  RecordScope,
  SharedProjectId,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import {
  recordScopeName,
  type PanelAction,
  type PanelChoice,
  type PanelContext,
  type PanelField,
  type PanelForm,
} from "../sharedContextPanel.ts";
import type { SharedContextAccountData } from "../sharedContextState.ts";
import type { PageContext, Paging, RowAction, SectionKey } from "./model.ts";

export type Reach = "offline" | "no-settings-access" | "settings-access";

export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const mib = 1_048_576;

const SHARED_CONTEXT = "Shared context";

export const SECTION_TITLES = {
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

export const LIMIT_PROMISE =
  "History stays until you delete it. Reaching the limit pauses uploads. It removes nothing.";

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;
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
export const formAction = (label: string, form: PanelForm): PanelAction => ({
  kind: "form",
  label,
  form,
});
export const named = (name: string, intent: PanelAction): RowAction => ({ name, intent });
export const destinationLabel = (target: ExposureTarget, title: string | null) => {
  const kind = target._tag === "thread" ? "thread" : "scheduled task";
  if (title === null) return `Unknown ${kind}`;
  return title.trim() === "" ? `Untitled ${kind}` : title;
};

export const environmentLabel = (
  environments: ReadonlyArray<EnvironmentAccess>,
  id: EnvironmentId,
) =>
  environments.find((item) => item.environmentId === id)?.name ??
  `Unknown environment · ${id.slice(0, 8)}`;

export function reach(environments: ReadonlyArray<EnvironmentAccess>, id: EnvironmentId): Reach {
  const environment = environments.find((item) => item.environmentId === id);
  if (environment === undefined || !environment.connected) return "offline";
  return environment.canWriteSettings ? "settings-access" : "no-settings-access";
}

export function accessBlocker(environments: ReadonlyArray<EnvironmentAccess>, id: EnvironmentId) {
  const name = environmentLabel(environments, id);
  const access = reach(environments, id);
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
    )?.name ?? "Linked checkout";
  const title = (target: ExposureTarget) =>
    destinationLabel(target, context.destinationTitle(target));
  const destination = (target: ExposureTarget) =>
    `“${title(target)}” on ${environment(target.environmentId)}`;
  const scope = (value: RecordScope) => recordScopeName(value, project);
  return { environment, project, checkout, title, destination, scope };
}
export type Names = ReturnType<typeof namesFor>;

export function paging<Cursor>(
  subject: string,
  rows: number,
  next: Cursor | null,
): Paging<Cursor> | null {
  if (rows === 0 && next === null) return null;
  return {
    first: { label: "First", name: `First page of ${subject}` },
    next: next === null ? null : { label: "Next", name: `Next page of ${subject}`, after: next },
  };
}

export const modelName = (profile: DistillProfile) =>
  `${PROVIDER_DISPLAY_NAMES[profile.driver] ?? profile.driver} · ${profile.model}`;
export const limitsText = (profile: DistillProfile) =>
  `Each run: up to ${profile.bounds.maxInputBytes / 1024} KiB input, ${profile.bounds.maxOutputBytes / 1024} KiB output, ${profile.bounds.timeoutMs / 1000} seconds.`;
