import {
  AccountRevision,
  type ContentDigest,
  type CoverageGap,
  type EvidenceRef,
  type MemoryBasis,
  type ModelCandidate,
  type PlanItem,
  type PlanItemKey,
  type ProgressEvidenceClass,
  type RecordId,
  type RecordRef,
  type RecordRevision,
  type RecordScope,
  type ReviewReason,
  type SharedProjectId,
  type SourceRevisionRef,
  SourceUnitManifest,
  type SourceUnitId,
  type WorkScope,
  type WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { stableStringify } from "../relaySigning.ts";
import { maskCredentials } from "./capture.ts";

export const EvidenceEligibility = Schema.Literals([
  "eligible",
  "deleted",
  "suppressed",
  "unselected-history",
  "unpublished",
]);
export type EvidenceEligibility = typeof EvidenceEligibility.Type;

export const EvidenceFact = Schema.Struct({
  sourceUnitId: SourceUnitManifest.fields.sourceUnitId,
  sourceClass: SourceUnitManifest.fields.sourceClass,
  sharedProjectId: SourceUnitManifest.fields.sharedProjectId,
  publishedAt: AccountRevision,
  eligibility: EvidenceEligibility,
  copiedFrom: SourceUnitManifest.fields.copiedFrom,
  preferenceScope: SourceUnitManifest.fields.preferenceScope,
  observation: SourceUnitManifest.fields.observation,
  workScopeId: SourceUnitManifest.fields.workScopeId,
  streamKey: Schema.optional(SourceUnitManifest.fields.streamKey),
  range: Schema.optional(SourceUnitManifest.fields.range),
});
export type EvidenceFact = typeof EvidenceFact.Type;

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
  readonly relation?: "contradicts" | "unknown";
  readonly sources?: ReadonlyArray<EvidenceRef>;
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
  evidence: ScopedEvidence,
  parsed: ParsedCandidate,
  authority: CurrentAuthority,
): CheckedInput => {
  const candidate = parsed.candidate;
  let targetProjectId: SharedProjectId | null;
  let workScopeId: WorkScopeId | null = null;
  let refs: ReadonlyArray<EvidenceRef>;
  switch (candidate._tag) {
    case "memory":
      targetProjectId =
        candidate.scope._tag === "personal" ? null : candidate.scope.sharedProjectId;
      workScopeId = candidate.scope._tag === "work" ? candidate.scope.workScopeId : null;
      refs = candidate.evidence;
      break;
    case "progress":
    case "plan-change":
      targetProjectId = candidate.sharedProjectId;
      refs = candidate.evidence;
      break;
    case "working-snapshot":
      targetProjectId = candidate.workScope.sharedProjectId;
      workScopeId = candidate.workScope.workScopeId;
      refs = Array.from(evidence.facts.values())
        .filter((fact) =>
          candidate.covers.some(
            (cover) =>
              fact.streamKey === cover.streamKey &&
              fact.range !== undefined &&
              fact.range.last <= cover.throughUnit,
          ),
        )
        .map((fact) => ({ sourceUnitId: fact.sourceUnitId }));
      break;
    default: {
      const unhandled: never = candidate;
      return unhandled;
    }
  }
  const support: EvidenceFact[] = [];
  const dropped: CheckedInput["dropped"][number][] = [];
  let inScope = targetProjectId === null || evidence.writableProjects.has(targetProjectId);
  for (const ref of refs) {
    const fact = evidence.facts.get(ref.sourceUnitId);
    if (fact === undefined || fact.sourceUnitId !== ref.sourceUnitId) {
      dropped.push({ ref, why: "missing" });
      continue;
    }
    inScope =
      inScope &&
      evidence.writableProjects.has(fact.sharedProjectId) &&
      (targetProjectId === null || fact.sharedProjectId === targetProjectId) &&
      (workScopeId === null || fact.workScopeId === workScopeId);
    if (fact.eligibility !== "eligible") {
      dropped.push({ ref, why: fact.eligibility });
    } else if (fact.sourceClass === "echo" || (fact.copiedFrom?.length ?? 0) > 0) {
      dropped.push({ ref, why: "echo" });
    } else {
      support.push(fact);
    }
  }
  return {
    candidate,
    claimFingerprint: parsed.claimFingerprint,
    target: targetProjectId ?? "personal",
    inScope,
    support,
    dropped,
    authority,
  };
};

export const decide = (input: CheckedInput): PublicationDecision => {
  const candidate = input.candidate;
  if (!input.inScope) {
    return { kind: "reject", reason: "out-of-scope" };
  }
  if (input.support.length === 0 || input.dropped.some((item) => item.why !== "echo")) {
    return { kind: "reject", reason: "ineligible-evidence" };
  }
  if (
    candidate._tag === "working-snapshot" &&
    !candidate.covers.every((cover) => {
      const ranges = [
        ...input.support.flatMap((fact) =>
          fact.streamKey === cover.streamKey &&
          fact.range !== undefined &&
          fact.range.last <= cover.throughUnit
            ? [fact.range]
            : [],
        ),
        ...candidate.gaps
          .filter((gap) => gap.streamKey === cover.streamKey && gap.range.last <= cover.throughUnit)
          .map((gap) => gap.range),
      ].sort((left, right) => left.first - right.first || left.last - right.last);
      let coveredThrough = -1;
      for (const range of ranges) {
        if (range.first > range.last || range.first > coveredThrough + 1) {
          return false;
        }
        coveredThrough = Math.max(coveredThrough, range.last);
      }
      return coveredThrough >= cover.throughUnit;
    })
  ) {
    return { kind: "reject", reason: "ineligible-evidence" };
  }
  if (input.support.some((fact) => fact.sourceClass === "runtime-guidance")) {
    return { kind: "reject", reason: "runtime-origin" };
  }
  if (input.authority.suppressedFingerprints.has(input.claimFingerprint)) {
    return { kind: "reject", reason: "suppressed-claim" };
  }
  const sources = input.support.map((fact) => ({ sourceUnitId: fact.sourceUnitId }));
  if (input.authority.contestedCorrection !== null) {
    const correction = input.authority.contestedCorrection;
    const newAuthorizedEvidence = input.support.some(
      (fact) =>
        (fact.sourceClass === "owner-input" || fact.sourceClass === "repository-observation") &&
        fact.publishedAt > correction.changedAt &&
        !correction.sources?.some((ref) => ref.sourceUnitId === fact.sourceUnitId),
    );
    if (candidate._tag !== "memory" || candidate.certainty !== "clear" || !newAuthorizedEvidence) {
      return { kind: "preserve-correction", correction: correction.ref };
    }
    const combinedSources = Array.from(
      new Map(
        [...sources, ...(correction.sources ?? [])].map((ref) => [ref.sourceUnitId, ref]),
      ).values(),
    );
    if (correction.relation !== "contradicts") {
      return {
        kind: "review",
        reason: "uncertain-conflict",
        sources: combinedSources,
        contests: correction.ref,
      };
    }
    return {
      kind: "review-preserve-correction",
      correction: correction.ref,
      sources: combinedSources,
    };
  }
  if (input.support.some((fact) => fact.sourceClass === "unknown")) {
    return { kind: "review", reason: "unknown-origin", sources, contests: null };
  }
  if (input.support.some((fact) => fact.sourceClass === "imported-artifact")) {
    return { kind: "review", reason: "imported-claim", sources, contests: null };
  }
  if (candidate._tag === "memory" && candidate.supersedes !== null) {
    const current = input.authority.supersededCurrent;
    if (
      current === null ||
      current.ref.recordId !== candidate.supersedes.recordId ||
      current.current !== candidate.supersedes.revision
    ) {
      return { kind: "reject", reason: "expected-revision-conflict" };
    }
  }
  if (candidate._tag === "memory" && candidate.certainty === "uncertain") {
    return { kind: "review", reason: "uncertain-conflict", sources, contests: null };
  }
  if (candidate._tag === "plan-change") {
    const current = input.authority.acceptedPlan;
    if (
      candidate.baseAccepted?.recordId !== current?.recordId ||
      candidate.baseAccepted?.revision !== current?.revision
    ) {
      return { kind: "reject", reason: "expected-revision-conflict" };
    }
    return {
      kind: "proposal",
      proposal: {
        sharedProjectId: candidate.sharedProjectId,
        baseAccepted: current,
        items: candidate.items,
        evidence: sources,
      },
    };
  }
  const ownerSupport = input.support.some((fact) => fact.sourceClass === "owner-input");
  const repositorySupport = input.support.some(
    (fact) => fact.sourceClass === "repository-observation",
  );
  const reportedProgress =
    candidate._tag === "progress" &&
    input.support.every((fact) => fact.sourceClass === "agent-output");
  if (!ownerSupport && !repositorySupport && !reportedProgress) {
    return { kind: "review", reason: "external-authorship", sources, contests: null };
  }
  switch (candidate._tag) {
    case "progress":
      return {
        kind: "publish",
        write: {
          kind: "progress",
          sharedProjectId: candidate.sharedProjectId,
          planItemKey: candidate.planItemKey,
          state: candidate.state,
          evidenceClass: deriveProgressClass(candidate.evidenceClass, input.support),
          evidence: sources,
        },
      };
    case "memory":
      if (
        candidate.scope._tag === "personal" &&
        !input.support.some(
          (fact) => fact.sourceClass === "owner-input" && fact.preferenceScope === "general",
        )
      ) {
        return { kind: "review", reason: "uncertain-scope", sources, contests: null };
      }
      return {
        kind: "publish",
        write: {
          kind: "memory",
          scope: candidate.scope,
          claim: candidate.claim,
          basis: ownerSupport ? "owner-input" : "repository-observation",
          evidence: sources,
          supersedes: candidate.supersedes,
        },
      };
    case "working-snapshot":
      return {
        kind: "publish",
        write: {
          kind: "working-snapshot",
          workScope: candidate.workScope,
          summary: candidate.summary,
          covers: candidate.covers,
          gaps: candidate.gaps,
          acceptedPlan: input.authority.acceptedPlan,
        },
      };
    default: {
      const unhandled: never = candidate;
      return unhandled;
    }
  }
};

export const deriveProgressClass = (
  _claimed: ProgressEvidenceClass,
  support: ReadonlyArray<EvidenceFact>,
): ProgressEvidenceClass => {
  const observations = support.filter(
    (fact) =>
      fact.eligibility === "eligible" &&
      fact.sourceClass === "repository-observation" &&
      (fact.copiedFrom?.length ?? 0) === 0,
  );
  if (observations.some((fact) => fact.observation === "check-passed")) {
    return "observed-check";
  }
  if (observations.some((fact) => fact.observation === "pull-request-state")) {
    return "pull-request-state";
  }
  if (observations.some((fact) => fact.observation === "repository-state")) {
    return "repository-state";
  }
  return "agent-self-report";
};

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

export const planForgetBatch = (
  targets: ReadonlyArray<MemoryEvidenceView>,
  others: ReadonlyArray<MemoryEvidenceView>,
): ForgetPlan => {
  const targetIds = new Set(targets.map((target) => target.ref.recordId));
  const units = new Map(
    targets.flatMap((target) => target.evidence).map((ref) => [ref.sourceUnitId, ref]),
  );
  return {
    units: Array.from(units.values()),
    collateral: others
      .filter(
        (other) =>
          !targetIds.has(other.ref.recordId) &&
          other.evidence.some((ref) => units.has(ref.sourceUnitId)),
      )
      .map((other) => ({
        record: other.ref,
        outcome: other.evidence.some((ref) => !units.has(ref.sourceUnitId))
          ? "keeps-other-support"
          : "remains-without-evidence",
      })),
  };
};

export const planForget = (
  target: MemoryEvidenceView,
  others: ReadonlyArray<MemoryEvidenceView>,
): ForgetPlan => planForgetBatch([target], others);

const normalizeClaimText = (text: string): string =>
  maskCredentials(text, { detectors: [], marks: [] }).text.trim().replace(/\s+/g, " ");

export const claimFingerprintText = (scope: RecordScope, claim: string): string =>
  stableStringify({ scope, claim: normalizeClaimText(claim) });

const candidateScope = (candidate: ModelCandidate): RecordScope => {
  switch (candidate._tag) {
    case "memory":
      return candidate.scope;
    case "working-snapshot":
      return {
        _tag: "work",
        sharedProjectId: candidate.workScope.sharedProjectId,
        workScopeId: candidate.workScope.workScopeId,
      };
    case "progress":
    case "plan-change":
      return { _tag: "project", sharedProjectId: candidate.sharedProjectId };
    default: {
      const unhandled: never = candidate;
      return unhandled;
    }
  }
};

const candidateClaimText = (candidate: ModelCandidate): string => {
  switch (candidate._tag) {
    case "memory":
      return maskCredentials(candidate.claim, { detectors: [], marks: [] }).text;
    case "working-snapshot":
      return maskCredentials(candidate.summary, { detectors: [], marks: [] }).text;
    case "plan-change":
      return (
        candidate.items
          .map((item) => maskCredentials(item.text, { detectors: [], marks: [] }).text)
          .join("\n") || "Proposed plan change"
      );
    case "progress":
      return `${candidate.planItemKey}: ${candidate.state}`;
    default: {
      const unhandled: never = candidate;
      return unhandled;
    }
  }
};

export const candidateFingerprintText = (candidate: ModelCandidate): string =>
  claimFingerprintText(candidateScope(candidate), candidateClaimText(candidate));

const scopeCovers = (broader: RecordScope, target: RecordScope): boolean => {
  switch (broader._tag) {
    case "personal":
      return true;
    case "project":
      return target._tag !== "personal" && target.sharedProjectId === broader.sharedProjectId;
    case "work":
      return (
        target._tag === "work" &&
        target.sharedProjectId === broader.sharedProjectId &&
        target.workScopeId === broader.workScopeId
      );
    default: {
      const unhandled: never = broader;
      return unhandled;
    }
  }
};

export interface CorrectionMatchCandidate {
  readonly ref: RecordRef;
  readonly scope: RecordScope;
  readonly changedAt: AccountRevision;
  readonly statement: string;
  readonly claimFingerprint: ContentDigest | null;
  readonly supersedes: RecordId | null;
  readonly supersededClaimFingerprint: ContentDigest | null;
  readonly sources?: ReadonlyArray<EvidenceRef>;
}

/** Matches a memory candidate against active corrections in covering scope by fingerprint, superseded-memory fingerprint, or same `supersedes` id. */
export const correctionFor = (
  candidate: {
    readonly scope: RecordScope;
    readonly claim: string;
    readonly claimFingerprint: ContentDigest;
    readonly supersedes: RecordId | null;
  },
  corrections: ReadonlyArray<CorrectionMatchCandidate>,
): CorrectionView | null => {
  const matched = corrections.filter((correction) => {
    if (!scopeCovers(correction.scope, candidate.scope)) return false;
    if (
      correction.claimFingerprint !== null &&
      correction.claimFingerprint === candidate.claimFingerprint
    ) {
      return true;
    }
    if (
      correction.supersededClaimFingerprint !== null &&
      correction.supersededClaimFingerprint === candidate.claimFingerprint
    ) {
      return true;
    }
    return (
      candidate.supersedes !== null &&
      correction.supersedes !== null &&
      correction.supersedes === candidate.supersedes
    );
  });
  if (matched.length === 0) return null;
  matched.sort((left, right) =>
    left.changedAt !== right.changedAt
      ? right.changedAt - left.changedAt
      : left.ref.recordId < right.ref.recordId
        ? -1
        : left.ref.recordId > right.ref.recordId
          ? 1
          : 0,
  );
  const chosen = matched[0];
  if (chosen === undefined) return null;
  const contradicts = normalizeClaimText(candidate.claim) !== normalizeClaimText(chosen.statement);
  return {
    ref: chosen.ref,
    scope: chosen.scope,
    changedAt: chosen.changedAt,
    relation: contradicts ? "contradicts" : "unknown",
    ...(chosen.sources === undefined ? {} : { sources: chosen.sources }),
  };
};
