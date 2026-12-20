import { msg } from "gt-i18n";
import type { SharedContextAccountData } from "../sharedContextState.ts";
import { buildAttention, buildHistory, buildSummary } from "./account.ts";
import { buildDayDream, buildEnvironments, buildImports } from "./environments.ts";
import type {
  Attention,
  DayDream,
  Destinations,
  Environments,
  History,
  Imports,
  PageContext,
  PageLists,
  Projects,
  RecordFilter,
  Records,
  SectionKey,
  Summary,
  Tone,
} from "./model.ts";
import { buildDestinations, buildProjects } from "./projects.ts";
import { buildRecords } from "./records.ts";
import { knownProjects, namesFor } from "./shared.ts";

export type PageView = "overview" | "sources" | "devices";

interface ViewDescriptor {
  readonly title: string;
  readonly explainer: string;
  readonly sections: ReadonlyArray<SectionKey>;
}

export const PAGE_VIEWS = {
  overview: {
    title: msg("Overview and memories"),
    explainer: "What shared context holds now and what needs your review.",
    sections: ["summary", "attention", "records"],
  },
  sources: {
    title: msg("Sources and Day dream"),
    explainer:
      "Which projects and folders feed shared context, and how Day dream turns them into memories.",
    sections: ["projects", "imports", "dayDream"],
  },
  devices: {
    title: msg("Devices and sync"),
    explainer: "Which environments keep a copy, where context goes, and what you deleted.",
    sections: ["environments", "destinations", "history"],
  },
} as const satisfies Record<PageView, ViewDescriptor>;

export const PAGE_VIEW_ORDER: ReadonlyArray<PageView> = ["overview", "sources", "devices"];

export const SECTION_IDS = {
  summary: "shared-context",
  attention: "shared-context-attention",
  records: "shared-context-records",
  projects: "shared-context-projects",
  imports: "shared-context-imports",
  dayDream: "shared-context-day-dream",
  environments: "shared-context-environments",
  destinations: "shared-context-destinations",
  history: "shared-context-history",
} as const satisfies Record<SectionKey, string>;

type SectionsOf<V extends PageView> = (typeof PAGE_VIEWS)[V]["sections"][number];
type Unplaced = Exclude<SectionKey, SectionsOf<PageView>>;
type PlacedTwice =
  | Extract<SectionsOf<"overview">, SectionsOf<"sources">>
  | Extract<SectionsOf<"overview">, SectionsOf<"devices">>
  | Extract<SectionsOf<"sources">, SectionsOf<"devices">>;
export const EVERY_SECTION_IN_ONE_VIEW: [Unplaced | PlacedTwice] extends [never] ? true : false =
  true;

export type ViewBody =
  | {
      readonly view: "overview";
      readonly summary: Summary;
      readonly attention: Attention;
      readonly records: Records;
    }
  | {
      readonly view: "sources";
      readonly projects: Projects;
      readonly imports: Imports;
      readonly dayDream: DayDream;
    }
  | {
      readonly view: "devices";
      readonly environments: Environments;
      readonly destinations: Destinations;
      readonly history: History;
    };

export interface ViewTab {
  readonly view: PageView;
  readonly title: string;
  readonly explainer: string;
  readonly badge: { readonly count: number; readonly tone: Tone } | null;
}

export interface PageModel {
  readonly tabs: ReadonlyArray<ViewTab>;
  readonly body: ViewBody;
}

export interface ViewInputs {
  readonly view: PageView;
  readonly data: SharedContextAccountData;
  readonly context: PageContext;
  readonly filter: RecordFilter;
  readonly lists: PageLists;
}

export interface SectionFocus {
  readonly view: PageView;
  readonly section: SectionKey;
  readonly sessionKey?: string | null;
}

const VIEW_BY_SECTION = (() => {
  const map = new Map<SectionKey, PageView>();
  for (const view of PAGE_VIEW_ORDER) {
    for (const section of PAGE_VIEWS[view].sections) {
      map.set(section, view);
    }
  }
  return map;
})();

const SECTION_BY_TARGET_ID = new Map<string, SectionKey>(
  (Object.entries(SECTION_IDS) as ReadonlyArray<readonly [SectionKey, string]>).map(
    ([section, targetId]) => [targetId, section],
  ),
);

export const sectionView = (section: SectionKey): PageView =>
  VIEW_BY_SECTION.get(section) ?? "overview";

export const sectionForTargetId = (targetId: string | null): SectionFocus | null => {
  if (targetId === null) return null;
  const section = SECTION_BY_TARGET_ID.get(targetId);
  return section === undefined ? null : { view: sectionView(section), section };
};

export function buildViewTabs(
  data: SharedContextAccountData,
  context: PageContext,
): ReadonlyArray<ViewTab> {
  const overview = data.overview;
  const pendingRequests = overview.pendingRequests.filter(
    (request) => request.state === "pending",
  ).length;
  const overviewAttentionCount =
    pendingRequests + overview.reviewItems + (overview.planProposals ?? 0);

  let deviceWarningCount = 0;
  for (const env of overview.environments) {
    if (env.state === "relink-required") {
      deviceWarningCount += 1;
      continue;
    }
    const status = context.checks.get(env.environmentId);
    if (
      status !== undefined &&
      (status.availability.kind === "held" || status.availability.kind === "relink-required")
    ) {
      deviceWarningCount += 1;
    }
  }

  return PAGE_VIEW_ORDER.map((view): ViewTab => {
    const descriptor = PAGE_VIEWS[view];
    const badge =
      view === "overview" && overviewAttentionCount > 0
        ? { count: overviewAttentionCount, tone: "warning" as const }
        : view === "devices" && deviceWarningCount > 0
          ? { count: deviceWarningCount, tone: "warning" as const }
          : null;
    return {
      view,
      title: descriptor.title,
      explainer: descriptor.explainer,
      badge,
    };
  });
}

export function buildView(inputs: ViewInputs): PageModel {
  const { view, data, context, filter, lists } = inputs;
  const projects = knownProjects(context);
  const names = namesFor(data, context, projects);
  const tabs = buildViewTabs(data, context);
  switch (view) {
    case "overview": {
      const projectSection = buildProjects(data, projects, names);
      return {
        tabs,
        body: {
          view: "overview",
          summary: buildSummary(data, projectSection),
          attention: buildAttention(data, context, names),
          records: buildRecords(data, filter, lists.recordsAfter, lists.lists.records, names),
        },
      };
    }
    case "sources": {
      const environments = buildEnvironments(data, context, projects, names);
      return {
        tabs,
        body: {
          view: "sources",
          projects: buildProjects(data, projects, names),
          imports: buildImports(data, context, lists.importsAfter, lists.lists.imports, names),
          dayDream: buildDayDream(data, context, environments, names),
        },
      };
    }
    case "devices": {
      return {
        tabs,
        body: {
          view: "devices",
          environments: buildEnvironments(data, context, projects, names),
          destinations: buildDestinations(data, context, names),
          history: buildHistory(data, names),
        },
      };
    }
    default: {
      const unhandled: never = view;
      return unhandled;
    }
  }
}

let pendingFocus: SectionFocus | null = null;

export const requestFocus = (focus: SectionFocus): void => {
  pendingFocus = focus;
};

export const clearFocus = (): void => {
  pendingFocus = null;
};

export const peekFocus = (expectedSessionKey?: string | null): SectionFocus | null => {
  const next = pendingFocus;
  if (next === null) return null;
  if (
    expectedSessionKey !== undefined &&
    next.sessionKey !== undefined &&
    next.sessionKey !== expectedSessionKey
  ) {
    return null;
  }
  return next;
};

export const consumeFocus = (expectedSessionKey?: string | null): SectionFocus | null => {
  const next = pendingFocus;
  pendingFocus = null;
  if (next === null) return null;
  if (
    expectedSessionKey !== undefined &&
    next.sessionKey !== undefined &&
    next.sessionKey !== expectedSessionKey
  ) {
    return null;
  }
  return next;
};
