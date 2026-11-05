import type {
  AccountRevision,
  ContentDigest,
  CoverageGap,
  EvidenceRef,
  MemoryBasis,
  ModelCandidate,
  PlanItem,
  PlanItemKey,
  ProgressEvidenceClass,
  RecordRef,
  RecordRevision,
  RecordScope,
  ReviewReason,
  SharedProjectId,
  SourceClass,
  SourceRevisionRef,
  SourceUnitId,
  WorkScope,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export type EvidenceEligibility =
  | "eligible"
  | "deleted"
  | "suppressed"
  | "unselected-history"
  | "unpublished";

export interface EvidenceFact {
  readonly sourceUnitId: SourceUnitId;
  readonly sourceClass: SourceClass;
  readonly sharedProjectId: SharedProjectId;
  readonly publishedAt: AccountRevision;
  readonly eligibility: EvidenceEligibility;
}

export interface ScopedEvidence {
  readonly writableProjects: ReadonlySet<SharedProjectId>;
  readonly facts: ReadonlyMap<SourceUnitId, EvidenceFact>;
}

export interface ParsedCandidate {
  readonly candidate: ModelCandidate;
  readonly claimFingerprint: ContentDigest;
}

export interface CorrectionView {
  readonly ref: RecordRef;
  readonly scope: RecordScope;
  readonly changedAt: AccountRevision;
}

export interface CurrentAuthority {
  readonly contestedCorrection: CorrectionView | null;
  readonly supersededCurrent: { readonly ref: RecordRef; readonly current: RecordRevision } | null;
  readonly suppressedFingerprints: ReadonlySet<ContentDigest>;
  readonly acceptedPlan: RecordRef | null;
}

export type DroppedEvidenceReason = Exclude<EvidenceEligibility, "eligible"> | "missing" | "echo";

export interface CheckedInput {
  readonly candidate: ModelCandidate;
  readonly claimFingerprint: ContentDigest;
  readonly target: SharedProjectId | "personal";
  readonly inScope: boolean;
  readonly support: ReadonlyArray<EvidenceFact>;
  readonly dropped: ReadonlyArray<{
    readonly ref: EvidenceRef;
    readonly why: DroppedEvidenceReason;
  }>;
  readonly authority: CurrentAuthority;
}

export type RecordWrite =
  | {
      readonly kind: "memory";
      readonly scope: RecordScope;
      readonly claim: string;
      readonly basis: MemoryBasis;
      readonly evidence: ReadonlyArray<EvidenceRef>;
      readonly supersedes: RecordRef | null;
    }
  | {
      readonly kind: "progress";
      readonly sharedProjectId: SharedProjectId;
      readonly planItemKey: PlanItemKey;
      readonly state: "in-progress" | "done";
      readonly evidenceClass: ProgressEvidenceClass;
      readonly evidence: ReadonlyArray<EvidenceRef>;
    }
  | {
      readonly kind: "working-snapshot";
      readonly workScope: WorkScope;
      readonly summary: string;
      readonly covers: ReadonlyArray<SourceRevisionRef>;
      readonly gaps: ReadonlyArray<CoverageGap>;
      readonly acceptedPlan: RecordRef | null;
    };

export interface PlanProposalWrite {
  readonly sharedProjectId: SharedProjectId;
  readonly baseAccepted: RecordRef | null;
  readonly items: ReadonlyArray<PlanItem>;
  readonly evidence: ReadonlyArray<EvidenceRef>;
}

export type CandidateRejection =
  | "out-of-scope"
  | "ineligible-evidence"
  | "runtime-origin"
  | "suppressed-claim"
  | "expected-revision-conflict";

/**
 * The checked outcome for one model candidate. No branch accepts a plan.
 * Plan acceptance exists only as the user control `decide-proposal`.
 */
export type PublicationDecision =
  | { readonly kind: "publish"; readonly write: RecordWrite }
  | {
      readonly kind: "review";
      readonly reason: ReviewReason;
      readonly sources: ReadonlyArray<EvidenceRef>;
      readonly contests: RecordRef | null;
    }
  | { readonly kind: "reject"; readonly reason: CandidateRejection }
  | { readonly kind: "preserve-correction"; readonly correction: RecordRef }
  | {
      readonly kind: "review-preserve-correction";
      readonly correction: RecordRef;
      readonly sources: ReadonlyArray<EvidenceRef>;
    }
  | { readonly kind: "proposal"; readonly proposal: PlanProposalWrite };

export const assemble = (
  _evidence: ScopedEvidence,
  _parsed: ParsedCandidate,
  _authority: CurrentAuthority,
): CheckedInput => notImplemented("assemble");

type DecisionRule = (input: CheckedInput) => PublicationDecision | null;

const rejectOutOfScope: DecisionRule = () => notImplemented("rejectOutOfScope");
const rejectWithoutEligibleSupport: DecisionRule = () =>
  notImplemented("rejectWithoutEligibleSupport");
const rejectRuntimeOnlySupport: DecisionRule = () => notImplemented("rejectRuntimeOnlySupport");
const rejectSuppressedClaim: DecisionRule = () => notImplemented("rejectSuppressedClaim");
const reviewUnknownOrigin: DecisionRule = () => notImplemented("reviewUnknownOrigin");
const guardContestedCorrection: DecisionRule = () => notImplemented("guardContestedCorrection");
const rejectStaleExpectedRevision: DecisionRule = () =>
  notImplemented("rejectStaleExpectedRevision");
const reviewUncertainCandidate: DecisionRule = () => notImplemented("reviewUncertainCandidate");
const proposePlanChange: DecisionRule = () => notImplemented("proposePlanChange");
const reviewExternalAuthorship: DecisionRule = () => notImplemented("reviewExternalAuthorship");
const reviewUncertainPersonalScope: DecisionRule = () =>
  notImplemented("reviewUncertainPersonalScope");
const publishChecked = (_input: CheckedInput): PublicationDecision =>
  notImplemented("publishChecked");

export const decide = (input: CheckedInput): PublicationDecision =>
  rejectOutOfScope(input) ??
  rejectWithoutEligibleSupport(input) ??
  rejectRuntimeOnlySupport(input) ??
  rejectSuppressedClaim(input) ??
  reviewUnknownOrigin(input) ??
  guardContestedCorrection(input) ??
  rejectStaleExpectedRevision(input) ??
  reviewUncertainCandidate(input) ??
  proposePlanChange(input) ??
  reviewExternalAuthorship(input) ??
  reviewUncertainPersonalScope(input) ??
  publishChecked(input);

export const deriveProgressClass = (
  _claimed: ProgressEvidenceClass,
  _support: ReadonlyArray<EvidenceFact>,
): ProgressEvidenceClass => notImplemented("deriveProgressClass");

export interface MemoryEvidenceView {
  readonly ref: RecordRef;
  readonly evidence: ReadonlyArray<EvidenceRef>;
}

export interface ForgetPlan {
  readonly units: ReadonlyArray<EvidenceRef>;
  readonly collateral: ReadonlyArray<{
    readonly record: RecordRef;
    readonly outcome: "keeps-other-support" | "remains-without-evidence";
  }>;
}

export const planForget = (
  _target: MemoryEvidenceView,
  _others: ReadonlyArray<MemoryEvidenceView>,
): ForgetPlan => notImplemented("planForget");
