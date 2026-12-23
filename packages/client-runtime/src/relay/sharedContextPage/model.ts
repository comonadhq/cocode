import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";
import {
  SharedRecordKind,
  type ControlRequestId,
  type DayDreamPassId,
  type DayDreamRunId,
  type DeletionId,
  type DeletionState,
  type EnvironmentBindingView,
  type ExposureTarget,
  type ImportGrant,
  type ImportGrantId,
  type ProviderRootGrant,
  type ProviderRootId,
  type PublicationHold,
  type PublicationRejection,
  type RecordId,
  type SharedProjectId,
  type Suppression,
  type SuppressionId,
} from "@cocode/contracts/sharedContext";
import type {
  PartitionHoldReason,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import type { CheckTarget, EnvironmentAccess } from "../sharedContextFlow.ts";
import type { PanelAction, PanelContext } from "../sharedContextPanel.ts";
import type { SharedContextAccountView } from "../sharedContextState.ts";

export type Tone = "success" | "warning" | "error" | "info" | "neutral";

export const RECORD_FILTERS = {
  review: { label: msg("To review"), kinds: ["review-item", "plan-proposal"] },
  memories: { label: msg("Memories"), kinds: ["memory", "correction"] },
  plans: {
    label: msg("Plans"),
    kinds: ["accepted-plan", "plan-proposal", "progress", "working-snapshot"],
  },
  all: { label: msg("All"), kinds: SharedRecordKind.literals },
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

export interface LoadFailure {
  readonly title: string;
  readonly detail: string;
  readonly retry: string;
  readonly retrying: boolean;
}

export interface PageContext {
  readonly environments: ReadonlyArray<EnvironmentAccess>;
  readonly projects: PanelContext["projects"];
  readonly destination: (target: ExposureTarget) => DestinationCandidate | null;
  readonly checks: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
  readonly checkTimes: {
    readonly overviewLoadedAt: DateTime.Utc;
    readonly checkedAt: ReadonlyMap<EnvironmentId, DateTime.Utc>;
  };
  readonly failed: ReadonlyMap<EnvironmentId, string>;
  readonly formatTime: (at: DateTime.Utc) => string;
  readonly formatWhen?: (at: DateTime.Utc) => string;
}

export type ViewState =
  | {
      readonly kind: "signed-out";
      readonly title: string;
      readonly detail: string;
      readonly signInBlocked: string | null;
    }
  | { readonly kind: "loading"; readonly title: string }
  | ({ readonly kind: "failed" } & LoadFailure)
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
  readonly kind:
    | "no-projects"
    | "no-links"
    | "paused"
    | "capture-off"
    | "needs-relink"
    | "capturing";
  readonly detail: string;
  readonly next: PanelAction | null;
};

export interface Usage {
  readonly title: string;
  readonly name: string;
  readonly detail: string;
  readonly status: Status | null;
  readonly amount: UsageAmount;
}

export type UsageTone = Extract<Tone, "neutral" | "warning" | "error">;

export type UsageAmount =
  | {
      readonly kind: "limited";
      readonly text: string;
      readonly usedBytes: number;
      readonly limitBytes: number;
      readonly tone: UsageTone;
    }
  | { readonly kind: "no-limit"; readonly text: string; readonly tone: UsageTone };

type SyncSeen =
  | { readonly source: "relay"; readonly receivedAt: DateTime.Utc; readonly asOf: DateTime.Utc }
  | { readonly source: "check"; readonly checkedAt: DateTime.Utc };

export type EnvironmentSync =
  | { readonly kind: "unknown" }
  | ({ readonly kind: "current" } & SyncSeen)
  | ({ readonly kind: "behind" } & SyncSeen)
  | {
      readonly kind: "held";
      readonly reason: PartitionHoldReason;
      readonly checkedAt: DateTime.Utc;
    }
  | { readonly kind: "unreachable"; readonly checkedAt: DateTime.Utc };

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
  readonly review: LiveAction | null;
  readonly approve: RowAction | null;
  readonly reject: RowAction;
}

export type PageLists = Pick<
  Extract<SharedContextAccountView, { readonly kind: "ready" }>,
  "recordsAfter" | "importsAfter" | "lists"
>;

export type ListView =
  | { readonly kind: "loaded" }
  | { readonly kind: "loading"; readonly title: string }
  | ({ readonly kind: "failed" } & LoadFailure);

export interface Paging<Cursor> {
  readonly first: { readonly label: string; readonly name: string } | null;
  readonly next: { readonly label: string; readonly name: string; readonly after: Cursor } | null;
}

export interface Records {
  readonly title: string;
  readonly filterName: string;
  readonly filter: RecordFilter;
  readonly filters: ReadonlyArray<{
    readonly value: RecordFilter;
    readonly label: string;
    readonly count: number | null;
  }>;
  readonly list: ListView;
  readonly rows: ReadonlyArray<RecordRow>;
  readonly empty: string | null;
  readonly addMemory: PanelAction;
  readonly paging: Paging<RecordId> | null;
}

export type CurrentMemory =
  | { readonly kind: "loaded"; readonly text: string }
  | { readonly kind: "failed"; readonly text: string };

export interface RecordRow {
  readonly key: RecordId;
  readonly kind: SharedRecordKind;
  readonly kindLabel: string;
  readonly scopeLabel: string;
  readonly text: string;
  readonly currentMemory: CurrentMemory | null;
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
  readonly rename: RowAction | null;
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
  readonly localProjectId: ProjectId | null;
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
  readonly addFolderHint: string | null;
  readonly folders: ReadonlyArray<FolderRow>;
  readonly list: ListView;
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
  readonly retry: LiveAction | null;
}

export interface DayDream {
  readonly title: string;
  readonly meaning: string;
  readonly status: Status & { readonly enabled: boolean; readonly blocker: string | null };
  readonly schedule: string;
  readonly due: string | null;
  readonly models: ModelList;
  readonly checkModels: CheckModels;
  readonly edit: PanelAction;
  readonly enable: PanelAction | null;
  readonly disable: PanelAction | null;
  readonly runNow: PanelAction | null;
  readonly running: string | null;
  readonly runs: ReadonlyArray<RunRow>;
  readonly olderRuns: string | null;
}

export type ModelList =
  | { readonly kind: "unchecked"; readonly hint: string }
  | {
      readonly kind: "checked";
      readonly rows: ReadonlyArray<{ readonly key: EnvironmentId; readonly text: string }>;
    };

export interface CheckModels {
  readonly label: string;
  readonly targets: ReadonlyArray<CheckTarget>;
  readonly skipped: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly reason: string;
  }>;
  readonly blocked: string | null;
}

export interface RunRow {
  readonly key: DayDreamRunId | DayDreamPassId;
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
      readonly target: CheckTarget;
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
  readonly detail: string | null;
  readonly sync: EnvironmentSync;
  readonly check: EnvironmentCheck;
  readonly local: LocalCheck;
  readonly unlink: ReadonlyArray<RowAction>;
}

export type LocalCheck =
  | { readonly kind: "unchecked" }
  | { readonly kind: "failed"; readonly text: string }
  | {
      readonly kind: "checked";
      readonly status: Status;
      readonly detail: string;
      readonly time: string | null;
      readonly notes: ReadonlyArray<{
        readonly key: PublicationHold | PublicationRejection;
        readonly text: string;
      }>;
      readonly clearHeld: ClearHeld | null;
    };

export interface ClearHeld {
  readonly label: string;
  readonly name: string;
  readonly blocked: string | null;
}

export interface History {
  readonly title: string;
  readonly summary: string;
  readonly excludedThreads: ReadonlyArray<ExcludedThreadRow>;
  readonly suppressions: ReadonlyArray<SuppressionRow>;
  readonly deletions: ReadonlyArray<DeletionRow>;
  readonly moreDeletions: string | null;
  readonly deleteArchive: PanelAction;
  readonly deleteArchiveDetail: string;
}

export interface ExcludedThreadRow {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly status: Status;
  readonly enable: RowAction | null;
}

export interface SuppressionRow {
  readonly key: SuppressionId;
  readonly title: string;
  readonly detail: string;
  readonly state: Suppression["state"];
  readonly status: Status;
  readonly view: RowAction;
  readonly undo: RowAction | null;
}

export interface DeletionRow {
  readonly key: DeletionId;
  readonly scope: string;
  readonly state: DeletionState;
  readonly status: Status;
}
