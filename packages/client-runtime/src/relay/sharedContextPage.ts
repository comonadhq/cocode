import type * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-i18n";
import type { Intent } from "./sharedContextFlow.ts";
import { capacityForm } from "./sharedContextPanel.ts";
import type { SharedContextAccountData, SharedContextAccountView } from "./sharedContextState.ts";
import type {
  LoadFailure,
  Page,
  PageContext,
  PageLists,
  RecordFilter,
  ViewState,
} from "./sharedContextPage/model.ts";
import { LABELS, formAction, knownProjects, namesFor } from "./sharedContextPage/shared.ts";
import { buildAttention, buildHistory, buildSummary } from "./sharedContextPage/account.ts";
import { buildRecords } from "./sharedContextPage/records.ts";
import { buildDestinations, buildProjects } from "./sharedContextPage/projects.ts";
import {
  buildDayDream,
  buildEnvironments,
  buildImports,
} from "./sharedContextPage/environments.ts";

export * from "./sharedContextPage/model.ts";
export * from "./sharedContextPage/views.ts";
export * from "./sharedContextPage/vocabulary.ts";
export * from "./sharedContextPage/inContext.ts";
export { LABELS, SECTION_ORDER } from "./sharedContextPage/shared.ts";
export { DESTINATION_CHOICE_CAP, chooseDestinations } from "./sharedContextPage/projects.ts";
export { rememberProjectMemory } from "./sharedContextPage/projectMemory.ts";
export { loadedFilter } from "./sharedContextPage/records.ts";

const UNAVAILABLE = "Shared context is unavailable because account services are not configured.";
const REFRESHING = "Refreshing shared context…";
const retryLabel = (retrying: boolean) => (retrying ? "Trying again…" : "Try again");

export function isDangerous(action: Intent): boolean {
  return (
    action.kind === "clear-held" ||
    action.kind === "delete" ||
    action.kind === "forget" ||
    action.kind === "forget-batch" ||
    (action.kind === "control" && action.destructive === true)
  );
}

export function busyLabel(intent: Intent): string | null {
  switch (intent.kind) {
    case "control":
      return intent.confirmation === undefined ? msg("Saving…") : null;
    case "clear-held":
      return intent.confirmed ? msg("Clearing held data…") : null;
    case "retry-import":
      return msg("Queuing import…");
    case "forget":
    case "forget-batch":
    case "delete":
    case "query":
      return msg("Loading preview…");
    case "work-scope":
      return msg("Loading topics…");
    case "remember":
    case "form":
    case "scan":
      return null;
    default: {
      const unhandled: never = intent;
      return unhandled;
    }
  }
}

export function describeView(view: SharedContextAccountView, cloudConfigured: boolean): ViewState {
  switch (view.kind) {
    case "signed-out": {
      const blocked = cloudConfigured ? null : UNAVAILABLE;
      return {
        kind: "signed-out",
        title: msg("Sign in to use shared context"),
        detail:
          blocked ??
          msg("Shared context keeps selected memories and plans in a private account archive."),
        signInBlocked: blocked,
      };
    }
    case "loading":
      return { kind: "loading", title: msg("Loading shared context…") };
    case "failed":
      return {
        kind: "failed",
        title: msg("Could not load shared context"),
        detail: view.message,
        retry: retryLabel(view.retrying),
        retrying: view.retrying,
      };
    case "disabled":
      return {
        kind: "disabled",
        title: msg("Turn on shared context"),
        detail: msg(
          "Turning on creates a private archive. Nothing uploads until you link a project and turn on capture.",
        ),
        enable: formAction("Turn on", capacityForm()),
      };
    case "ready":
      return view.refreshing
        ? { kind: "refreshing", title: REFRESHING }
        : { kind: "ready", title: msg("Shared context is on") };
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

export function checkedStatus(
  view: Extract<SharedContextAccountView, { readonly kind: "ready" }>,
  formatTime: (at: DateTime.Utc) => string,
): string {
  return view.refreshing ? REFRESHING : LABELS.checked(formatTime(view.checkedAt));
}

export function refreshFailure(
  view: Extract<SharedContextAccountView, { readonly kind: "ready" }>,
  formatTime: (at: DateTime.Utc) => string,
): LoadFailure | null {
  if (view.refreshError === null) return null;
  return {
    title: msg("Could not refresh shared context"),
    detail: mSource(
      msg`${{ error: view.refreshError }} Showing data from ${{ time: formatTime(view.checkedAt) }}.`,
    ),
    retry: retryLabel(view.refreshing),
    retrying: view.refreshing,
  };
}

export function buildPage(
  data: SharedContextAccountData,
  context: PageContext,
  filter: RecordFilter,
  lists: PageLists,
): Page {
  const projects = knownProjects(context);
  const names = namesFor(data, context, projects);
  const projectSection = buildProjects(data, projects, names);
  const environments = buildEnvironments(data, context, projects, names);
  return {
    summary: buildSummary(data, projectSection),
    attention: buildAttention(data, context, names),
    records: buildRecords(data, filter, lists.recordsAfter, lists.lists.records, names),
    projects: projectSection,
    destinations: buildDestinations(data, context, names),
    imports: buildImports(data, context, lists.importsAfter, lists.lists.imports, names),
    dayDream: buildDayDream(data, context, environments, names),
    environments,
    history: buildHistory(data, names),
  };
}
