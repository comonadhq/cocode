import type { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@cocode/contracts";
import type {
  AccountControlState,
  AccountId,
  AccountRevision,
  CoverageGap,
  Deletion,
  PlanItem,
  ProjectLink,
  RecordRef,
  SharedProjectId,
  SharedRecord,
  SourceClass,
  SourceRevisionRef,
  SourceUnitId,
  SourceUnitManifest,
  Suppression,
  UnitRange,
  WorkScope,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export type Freshness =
  | { readonly kind: "current"; readonly revision: AccountRevision }
  | {
      readonly kind: "stale";
      readonly reason: "relay-unreachable";
      readonly lastSyncedRevision: AccountRevision;
    };

export interface CachedSource {
  readonly manifest: SourceUnitManifest;
  readonly maskedText: string | null;
}

export interface CacheSnapshot {
  readonly accountId: AccountId;
  readonly freshness: Freshness;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly controls: AccountControlState;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly sources: ReadonlyArray<CachedSource>;
  readonly suppressions: ReadonlyArray<Suppression>;
  readonly deletions: ReadonlyArray<Deletion>;
}

export type BriefAudience =
  | { readonly kind: "private-thread"; readonly threadId: ThreadId }
  | { readonly kind: "guest-shared-thread"; readonly threadId: ThreadId }
  | {
      readonly kind: "webhook-task";
      readonly threadId: ThreadId;
      readonly scheduledTaskId: ScheduledTaskId;
    };

export interface ViewRequest {
  readonly environmentId: EnvironmentId;
  readonly localProjectId: ProjectId;
  readonly audience: BriefAudience;
  readonly branch: string | null;
  readonly explicitWorkScope: WorkScopeId | null;
}

export type WorkScopeAttachment =
  | {
      readonly kind: "attached";
      readonly scope: WorkScope;
      readonly via: "explicit" | "exact-branch";
    }
  | {
      readonly kind: "project-only";
      readonly reason:
        | "no-work-scopes"
        | "missing-branch"
        | "no-branch-match"
        | "ambiguous-branch"
        | "explicit-not-eligible";
    };

export type RecordAuthorityLabel =
  | "correction"
  | "memory"
  | "progress-verified"
  | "progress-self-report";

export interface BriefRecordItem {
  readonly ref: RecordRef;
  readonly text: string;
  readonly authority: RecordAuthorityLabel;
  readonly scope: "personal" | "project" | "work";
}

export interface BriefSourceItem {
  readonly sourceUnitId: SourceUnitId;
  readonly revision: SourceRevisionRef;
  readonly sourceClass: SourceClass;
  readonly excerpt: string;
}

export interface AuthorizedView {
  readonly sharedProjectId: SharedProjectId;
  readonly freshness: Freshness;
  readonly workScope: WorkScopeAttachment;
  readonly snapshot: {
    readonly ref: RecordRef;
    readonly summary: string;
    readonly covers: ReadonlyArray<SourceRevisionRef>;
  } | null;
  readonly acceptedPlan: {
    readonly ref: RecordRef;
    readonly items: ReadonlyArray<PlanItem>;
  } | null;
  readonly records: ReadonlyArray<BriefRecordItem>;
  readonly recentSources: ReadonlyArray<BriefSourceItem>;
  readonly unsummarized: ReadonlyArray<SourceRevisionRef>;
  readonly gaps: ReadonlyArray<CoverageGap>;
}

export type ViewOutcome =
  | { readonly kind: "view"; readonly view: AuthorizedView }
  | {
      readonly kind: "unavailable";
      readonly reason: "no-cache" | "no-active-link" | "exposure-off" | "partition-held";
    };

export const authorizeView = (_cache: CacheSnapshot | null, _request: ViewRequest): ViewOutcome =>
  notImplemented("authorizeView");

export const resolveWorkScope = (
  _candidates: ReadonlyArray<WorkScope>,
  _destination: {
    readonly sharedProjectId: SharedProjectId;
    readonly branch: string | null;
    readonly explicit: WorkScopeId | null;
  },
): WorkScopeAttachment => notImplemented("resolveWorkScope");

export interface EnvelopeSpec {
  readonly frame: (body: string) => string;
}

export interface ContextBudget {
  readonly maxBytes: number;
  readonly envelope: EnvelopeSpec;
}

export type DeliveredRef =
  | { readonly kind: "record"; readonly ref: RecordRef }
  | { readonly kind: "source"; readonly sourceUnitId: SourceUnitId };

export interface BriefCoverage {
  readonly freshness: Freshness;
  readonly workScope: WorkScopeAttachment;
  readonly snapshotCovers: ReadonlyArray<SourceRevisionRef>;
  readonly unsummarized: ReadonlyArray<SourceRevisionRef>;
  readonly gaps: ReadonlyArray<CoverageGap>;
}

/**
 * A provider-ready brief or an explicit unavailable result. `byteLength` counts the framed
 * text, coverage labels and envelope, and never exceeds the budget.
 * `delivered` names every record and source revision in the text, in rank order.
 */
export type SelectedBrief =
  | {
      readonly kind: "brief";
      readonly text: string;
      readonly byteLength: number;
      readonly delivered: ReadonlyArray<DeliveredRef>;
      readonly omitted: ReadonlyArray<DeliveredRef>;
      readonly coverage: BriefCoverage;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "zero-budget" | "required-metadata-exceeds-budget";
    };

export const select = (_view: AuthorizedView, _budget: ContextBudget): SelectedBrief =>
  notImplemented("select");

export const utf8ByteLength = (_text: string): number => notImplemented("utf8ByteLength");

export type RetrievalQuery =
  | { readonly kind: "search"; readonly text: string; readonly limit: number }
  | { readonly kind: "record"; readonly ref: RecordRef }
  | {
      readonly kind: "source";
      readonly sourceUnitId: SourceUnitId;
      readonly range: UnitRange | null;
    };

export type RetrievalResult =
  | {
      readonly kind: "results";
      readonly text: string;
      readonly delivered: ReadonlyArray<DeliveredRef>;
      readonly truncated: boolean;
      readonly freshness: Freshness;
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "unavailable"; readonly reason: "zero-budget" | "body-not-cached" };

export const selectRetrieval = (
  _view: AuthorizedView,
  _query: RetrievalQuery,
  _budget: ContextBudget,
): RetrievalResult => notImplemented("selectRetrieval");
