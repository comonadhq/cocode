import {
  AccountRevision,
  ContentDigest,
  ModelCandidate,
  RecordRef,
  RecordRevision,
  SharedProjectId,
  SourceUnitId,
  SourceStreamKey,
  WorkScopeId,
  type SourceClass,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  assemble,
  candidateFingerprintText,
  claimFingerprintText,
  correctionFor,
  decide,
  deriveProgressClass,
  planForget,
  planForgetBatch,
  type CorrectionMatchCandidate,
  type CurrentAuthority,
  type CorrectionView,
  type EvidenceEligibility,
  type EvidenceFact,
  type ScopedEvidence,
} from "./authority.ts";

const decodeAccountRevision = Schema.decodeSync(AccountRevision);
const decodeContentDigest = Schema.decodeSync(ContentDigest);
const decodeCandidate = Schema.decodeUnknownSync(ModelCandidate);
const decodeRecordRef = Schema.decodeSync(RecordRef);
const decodeRecordRevision = Schema.decodeSync(RecordRevision);
const decodeSharedProjectId = Schema.decodeSync(SharedProjectId);
const decodeSourceUnitId = Schema.decodeSync(SourceUnitId);
const decodeSourceStreamKey = Schema.decodeSync(SourceStreamKey);
const decodeWorkScopeId = Schema.decodeSync(WorkScopeId);

const setup = () => {
  const sharedProjectId = decodeSharedProjectId("project-one");
  const sourceUnitId = decodeSourceUnitId("source-one");
  const claimFingerprint = decodeContentDigest("a".repeat(64));
  const candidate = decodeCandidate({
    _tag: "memory",
    scope: { _tag: "project", sharedProjectId },
    claim: "Use pnpm for this project.",
    certainty: "clear",
    evidence: [{ sourceUnitId }],
    supersedes: null,
  });
  const fact = {
    sourceUnitId,
    sourceClass: "owner-input",
    sharedProjectId,
    publishedAt: decodeAccountRevision(1),
    eligibility: "eligible",
  } as const;
  const evidence: ScopedEvidence = {
    writableProjects: new Set([sharedProjectId]),
    facts: new Map([[sourceUnitId, fact]]),
  };
  const authority: CurrentAuthority = {
    contestedCorrection: null,
    supersededCurrent: null,
    suppressedFingerprints: new Set(),
    acceptedPlan: null,
  };
  return {
    sharedProjectId,
    sourceUnitId,
    claimFingerprint,
    candidate,
    fact,
    evidence,
    authority,
    decide: (
      changes: {
        readonly evidence?: ScopedEvidence;
        readonly candidate?: ModelCandidate;
        readonly authority?: CurrentAuthority;
      } = {},
    ) =>
      decide(
        assemble(
          changes.evidence ?? evidence,
          { candidate: changes.candidate ?? candidate, claimFingerprint },
          changes.authority ?? authority,
        ),
      ),
  };
};

describe("shared context publication", () => {
  it("excludes runtime guidance while accepting owner evidence [control:sc-source-runtime-evidence]", () => {
    const fixture = setup();
    const fromSource = (sourceClass: SourceClass) =>
      fixture.decide({
        evidence: {
          ...fixture.evidence,
          facts: new Map([[fixture.sourceUnitId, { ...fixture.fact, sourceClass }]]),
        },
      });

    expect([fromSource("runtime-guidance"), fromSource("owner-input")]).toEqual([
      { kind: "reject", reason: "runtime-origin" },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "project", sharedProjectId: "project-one" },
          claim: "Use pnpm for this project.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: null,
        },
      },
    ]);
  });

  it("rejects unlinked destinations and evidence from another project [control:sc-scope-publication]", () => {
    const fixture = setup();
    const otherProject = decodeSharedProjectId("project-two");
    const copiedUnit = decodeSourceUnitId("cross-project-copy");

    expect([
      fixture.decide({ evidence: { ...fixture.evidence, writableProjects: new Set() } }),
      fixture.decide({
        evidence: {
          ...fixture.evidence,
          facts: new Map([
            [fixture.sourceUnitId, { ...fixture.fact, sharedProjectId: otherProject }],
          ]),
        },
      }),
      fixture.decide({
        candidate: decodeCandidate({
          ...fixture.candidate,
          scope: { _tag: "project", sharedProjectId: decodeSharedProjectId("personal") },
        }),
      }),
      fixture.decide({
        candidate: decodeCandidate({
          ...fixture.candidate,
          evidence: [{ sourceUnitId: fixture.sourceUnitId }, { sourceUnitId: copiedUnit }],
        }),
        evidence: {
          ...fixture.evidence,
          facts: new Map<SourceUnitId, EvidenceFact>([
            [fixture.sourceUnitId, fixture.fact],
            [
              copiedUnit,
              {
                ...fixture.fact,
                sourceUnitId: copiedUnit,
                sourceClass: "echo",
                sharedProjectId: otherProject,
              },
            ],
          ]),
        },
      }),
    ]).toEqual([
      { kind: "reject", reason: "out-of-scope" },
      { kind: "reject", reason: "out-of-scope" },
      { kind: "reject", reason: "out-of-scope" },
      { kind: "reject", reason: "out-of-scope" },
    ]);
  });

  it("does not rebuild claims from unavailable evidence [control:sc-forget-ineligible-support]", () => {
    const fixture = setup();
    const unavailable: ReadonlyArray<EvidenceEligibility> = [
      "deleted",
      "suppressed",
      "unselected-history",
      "unpublished",
    ];

    expect([
      fixture.decide({ evidence: { ...fixture.evidence, facts: new Map() } }),
      ...unavailable.map((eligibility) =>
        fixture.decide({
          evidence: {
            ...fixture.evidence,
            facts: new Map([[fixture.sourceUnitId, { ...fixture.fact, eligibility }]]),
          },
        }),
      ),
    ]).toEqual([
      { kind: "reject", reason: "ineligible-evidence" },
      { kind: "reject", reason: "ineligible-evidence" },
      { kind: "reject", reason: "ineligible-evidence" },
      { kind: "reject", reason: "ineligible-evidence" },
      { kind: "reject", reason: "ineligible-evidence" },
    ]);
  });

  it("uses independent support without promoting copied context [control:sc-echo-independent-support]", () => {
    const fixture = setup();
    const independentId = decodeSourceUnitId("independent-source");
    const copied = { ...fixture.fact, sourceClass: "echo" } as const;
    const copiedEvidence: ScopedEvidence = {
      ...fixture.evidence,
      facts: new Map([[fixture.sourceUnitId, copied]]),
    };
    const withIndependent = decodeCandidate({
      ...fixture.candidate,
      evidence: [{ sourceUnitId: fixture.sourceUnitId }, { sourceUnitId: independentId }],
    });

    expect([
      fixture.decide({ evidence: copiedEvidence }),
      fixture.decide({
        evidence: {
          ...fixture.evidence,
          facts: new Map([
            [
              fixture.sourceUnitId,
              {
                ...fixture.fact,
                copiedFrom: [decodeRecordRef({ recordId: "delivered-memory", revision: 1 })],
              },
            ],
          ]),
        },
      }),
      fixture.decide({
        candidate: withIndependent,
        evidence: {
          ...copiedEvidence,
          facts: new Map<SourceUnitId, EvidenceFact>([
            [fixture.sourceUnitId, copied],
            [independentId, { ...fixture.fact, sourceUnitId: independentId }],
          ]),
        },
      }),
    ]).toEqual([
      { kind: "reject", reason: "ineligible-evidence" },
      { kind: "reject", reason: "ineligible-evidence" },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "project", sharedProjectId: "project-one" },
          claim: "Use pnpm for this project.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: "independent-source" }],
          supersedes: null,
        },
      },
    ]);
  });

  it("reviews uncertain and untrusted claims while accepting repository facts [control:sc-authority-source-review]", () => {
    const fixture = setup();
    const fromClass = (sourceClass: SourceClass) =>
      fixture.decide({
        evidence: {
          ...fixture.evidence,
          facts: new Map([[fixture.sourceUnitId, { ...fixture.fact, sourceClass }]]),
        },
      });

    expect([
      fromClass("unknown"),
      fromClass("imported-artifact"),
      fromClass("guest"),
      fixture.decide({
        candidate: decodeCandidate({
          ...fixture.candidate,
          certainty: "uncertain",
        }),
      }),
      fromClass("repository-observation"),
    ]).toEqual([
      {
        kind: "review",
        reason: "unknown-origin",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "review",
        reason: "imported-claim",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "review",
        reason: "external-authorship",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "review",
        reason: "uncertain-conflict",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "project", sharedProjectId: "project-one" },
          claim: "Use pnpm for this project.",
          basis: "repository-observation",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: null,
        },
      },
    ]);
  });

  it("rejects suppressed claims and stale replacement revisions [control:sc-authority-version-fence]", () => {
    const fixture = setup();
    const expected = decodeRecordRef({ recordId: "memory-one", revision: 2 });
    const candidate = decodeCandidate({
      ...fixture.candidate,
      supersedes: expected,
    });

    expect([
      fixture.decide({
        authority: {
          ...fixture.authority,
          suppressedFingerprints: new Set([fixture.claimFingerprint]),
        },
      }),
      fixture.decide({
        candidate,
        authority: {
          ...fixture.authority,
          supersededCurrent: {
            ref: expected,
            current: decodeRecordRevision(3),
          },
        },
      }),
      fixture.decide({
        candidate,
        authority: {
          ...fixture.authority,
          supersededCurrent: {
            ref: expected,
            current: decodeRecordRevision(2),
          },
        },
      }),
    ]).toEqual([
      { kind: "reject", reason: "suppressed-claim" },
      { kind: "reject", reason: "expected-revision-conflict" },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "project", sharedProjectId: "project-one" },
          claim: "Use pnpm for this project.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: { recordId: "memory-one", revision: 2 },
        },
      },
    ]);
  });

  it("preserves a current correction despite omitted supersedes and stale or uncertain claims [control:sc-authority-order]", () => {
    const fixture = setup();
    const correction = decodeRecordRef({ recordId: "correction-one", revision: 3 });
    const authority: CurrentAuthority = {
      ...fixture.authority,
      contestedCorrection: {
        ref: correction,
        scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
        changedAt: decodeAccountRevision(2),
      },
    };
    const withRevision = (revision: number, certainty: "clear" | "uncertain") =>
      fixture.decide({
        authority,
        candidate: decodeCandidate({ ...fixture.candidate, certainty }),
        evidence: {
          ...fixture.evidence,
          facts: new Map([
            [
              fixture.sourceUnitId,
              { ...fixture.fact, publishedAt: decodeAccountRevision(revision) },
            ],
          ]),
        },
      });

    expect([
      withRevision(1, "clear"),
      withRevision(2, "clear"),
      withRevision(3, "uncertain"),
    ]).toEqual([
      { kind: "preserve-correction", correction: { recordId: "correction-one", revision: 3 } },
      { kind: "preserve-correction", correction: { recordId: "correction-one", revision: 3 } },
      { kind: "preserve-correction", correction: { recordId: "correction-one", revision: 3 } },
    ]);
  });

  it("reviews new contrary evidence with both sources while preserving the correction [control:sc-dispute-review]", () => {
    const fixture = setup();
    const originalId = decodeSourceUnitId("correction-source");
    const correction: CorrectionView = {
      ref: decodeRecordRef({ recordId: "correction-one", revision: 3 }),
      scope: { _tag: "project", sharedProjectId: fixture.sharedProjectId },
      changedAt: decodeAccountRevision(2),
      relation: "contradicts",
      sources: [{ sourceUnitId: originalId }],
    };
    const evidence: ScopedEvidence = {
      ...fixture.evidence,
      facts: new Map([
        [
          fixture.sourceUnitId,
          {
            ...fixture.fact,
            sourceClass: "repository-observation",
            publishedAt: decodeAccountRevision(3),
          },
        ],
      ]),
    };
    const authority: CurrentAuthority = { ...fixture.authority, contestedCorrection: correction };

    expect([
      fixture.decide({ evidence, authority }),
      fixture.decide({
        evidence,
        authority: {
          ...authority,
          contestedCorrection: { ...correction, relation: "unknown" },
        },
      }),
      fixture.decide({
        evidence: {
          ...fixture.evidence,
          facts: new Map([
            [
              fixture.sourceUnitId,
              {
                ...fixture.fact,
                sourceClass: "agent-output",
                publishedAt: decodeAccountRevision(3),
              },
            ],
          ]),
        },
        authority,
      }),
    ]).toEqual([
      {
        kind: "review-preserve-correction",
        correction: { recordId: "correction-one", revision: 3 },
        sources: [{ sourceUnitId: "source-one" }, { sourceUnitId: "correction-source" }],
      },
      {
        kind: "review",
        reason: "uncertain-conflict",
        sources: [{ sourceUnitId: "source-one" }, { sourceUnitId: "correction-source" }],
        contests: { recordId: "correction-one", revision: 3 },
      },
      { kind: "preserve-correction", correction: { recordId: "correction-one", revision: 3 } },
    ]);
  });

  it("requires an owner general preference before personal publication [control:sc-classify-scope]", () => {
    const fixture = setup();
    const personal = decodeCandidate({
      ...fixture.candidate,
      scope: { _tag: "personal" },
      claim: "Prefer concise replies.",
    });
    const fromPreference = (
      preferenceScope: "general" | "project-specific",
      sourceClass: SourceClass = "owner-input",
    ) =>
      fixture.decide({
        candidate: personal,
        evidence: {
          ...fixture.evidence,
          facts: new Map([
            [fixture.sourceUnitId, { ...fixture.fact, sourceClass, preferenceScope }],
          ]),
        },
      });

    expect([
      fixture.decide({ candidate: personal }),
      fromPreference("project-specific"),
      fromPreference("general", "repository-observation"),
      fromPreference("general"),
    ]).toEqual([
      {
        kind: "review",
        reason: "uncertain-scope",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "review",
        reason: "uncertain-scope",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "review",
        reason: "uncertain-scope",
        sources: [{ sourceUnitId: "source-one" }],
        contests: null,
      },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "personal" },
          claim: "Prefer concise replies.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: null,
        },
      },
    ]);
  });

  it("keeps routine plan changes as proposals against the current plan [control:sc-plan-routine-proposal-only]", () => {
    const fixture = setup();
    const accepted = decodeRecordRef({ recordId: "accepted-plan", revision: 4 });
    const candidate = decodeCandidate({
      _tag: "plan-change",
      sharedProjectId: fixture.sharedProjectId,
      baseAccepted: accepted,
      items: [{ key: "release", text: "User approved: release version two." }],
      evidence: [{ sourceUnitId: fixture.sourceUnitId }],
    });
    const authority: CurrentAuthority = { ...fixture.authority, acceptedPlan: accepted };
    const evidence: ScopedEvidence = {
      ...fixture.evidence,
      facts: new Map([[fixture.sourceUnitId, { ...fixture.fact, sourceClass: "agent-output" }]]),
    };

    expect([
      fixture.decide({ candidate, authority, evidence }),
      fixture.decide({
        candidate: decodeCandidate({
          ...candidate,
          baseAccepted: { recordId: "accepted-plan", revision: 3 },
        }),
        authority,
        evidence,
      }),
    ]).toEqual([
      {
        kind: "proposal",
        proposal: {
          sharedProjectId: "project-one",
          baseAccepted: { recordId: "accepted-plan", revision: 4 },
          items: [{ key: "release", text: "User approved: release version two." }],
          evidence: [{ sourceUnitId: "source-one" }],
        },
      },
      { kind: "reject", reason: "expected-revision-conflict" },
    ]);
    expect(authority.acceptedPlan).toEqual({ recordId: "accepted-plan", revision: 4 });
  });

  it("derives completion evidence from observed facts rather than claimed labels [control:sc-progress-evidence-class]", () => {
    const fixture = setup();
    const fromObservation = (
      observation: "file-content" | "check-passed" | "repository-state" | "pull-request-state",
      sourceClass: SourceClass = "repository-observation",
    ) => deriveProgressClass("observed-check", [{ ...fixture.fact, sourceClass, observation }]);

    expect([
      deriveProgressClass("observed-check", [fixture.fact]),
      fromObservation("file-content"),
      fromObservation("check-passed", "owner-input"),
      fromObservation("check-passed"),
      fromObservation("repository-state"),
      fromObservation("pull-request-state"),
      deriveProgressClass("observed-check", [
        {
          ...fixture.fact,
          sourceClass: "repository-observation",
          observation: "check-passed",
          eligibility: "suppressed",
        },
      ]),
    ]).toEqual([
      "agent-self-report",
      "agent-self-report",
      "agent-self-report",
      "observed-check",
      "repository-state",
      "pull-request-state",
      "agent-self-report",
    ]);
  });

  it("publishes agent progress as self-report until a real check supports it [control:sc-progress-record-class]", () => {
    const fixture = setup();
    const candidate = decodeCandidate({
      _tag: "progress",
      sharedProjectId: fixture.sharedProjectId,
      planItemKey: "test-suite",
      state: "done",
      evidenceClass: "observed-check",
      evidence: [{ sourceUnitId: fixture.sourceUnitId }],
    });
    const fromFact = (fact: EvidenceFact) =>
      fixture.decide({
        candidate,
        evidence: { ...fixture.evidence, facts: new Map([[fixture.sourceUnitId, fact]]) },
      });
    const observed: EvidenceFact = {
      ...fixture.fact,
      sourceClass: "repository-observation",
      observation: "check-passed",
    };

    expect([
      fromFact({ ...fixture.fact, sourceClass: "agent-output" }),
      fromFact(observed),
    ]).toEqual([
      {
        kind: "publish",
        write: {
          kind: "progress",
          sharedProjectId: "project-one",
          planItemKey: "test-suite",
          state: "done",
          evidenceClass: "agent-self-report",
          evidence: [{ sourceUnitId: "source-one" }],
        },
      },
      {
        kind: "publish",
        write: {
          kind: "progress",
          sharedProjectId: "project-one",
          planItemKey: "test-suite",
          state: "done",
          evidenceClass: "observed-check",
          evidence: [{ sourceUnitId: "source-one" }],
        },
      },
    ]);
    expect(
      deriveProgressClass(deriveProgressClass("agent-self-report", [observed]), [observed]),
    ).toBe("observed-check");
  });

  it("keeps work-scoped evidence within its exact work scope [control:sc-scope-work-publication]", () => {
    const fixture = setup();
    const workScopeId = decodeWorkScopeId("work-one");
    const otherWorkScope = decodeWorkScopeId("work-two");
    const candidate = decodeCandidate({
      ...fixture.candidate,
      scope: { _tag: "work", sharedProjectId: fixture.sharedProjectId, workScopeId },
    });
    const fromWork = (sourceScope: WorkScopeId) =>
      fixture.decide({
        candidate,
        evidence: {
          ...fixture.evidence,
          facts: new Map([[fixture.sourceUnitId, { ...fixture.fact, workScopeId: sourceScope }]]),
        },
      });

    expect([
      fixture.decide({ candidate }),
      fromWork(otherWorkScope),
      fromWork(workScopeId),
    ]).toEqual([
      { kind: "reject", reason: "out-of-scope" },
      { kind: "reject", reason: "out-of-scope" },
      {
        kind: "publish",
        write: {
          kind: "memory",
          scope: { _tag: "work", sharedProjectId: "project-one", workScopeId: "work-one" },
          claim: "Use pnpm for this project.",
          basis: "owner-input",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: null,
        },
      },
    ]);
  });

  it("publishes a snapshot only through supported source coverage [control:sc-scope-snapshot-publication]", () => {
    const fixture = setup();
    const workScopeId = decodeWorkScopeId("work-one");
    const streamKey = decodeSourceStreamKey("stream-one");
    const accepted = decodeRecordRef({ recordId: "accepted-plan", revision: 4 });
    const candidate = decodeCandidate({
      _tag: "working-snapshot",
      workScope: {
        sharedProjectId: fixture.sharedProjectId,
        workScopeId,
        environmentId: "environment-one",
        threadId: null,
        branch: "feature-one",
        label: "Feature one",
      },
      summary: "The implementation uses pnpm.",
      covers: [{ streamKey, throughUnit: 0 }],
      gaps: [],
    });
    const evidence: ScopedEvidence = {
      ...fixture.evidence,
      facts: new Map([
        [
          fixture.sourceUnitId,
          { ...fixture.fact, workScopeId, streamKey, range: { first: 0, last: 0 } },
        ],
      ]),
    };
    const authority = { ...fixture.authority, acceptedPlan: accepted };
    const afterGapId = decodeSourceUnitId("source-after-gap");
    const gappedCandidate = decodeCandidate({
      ...candidate,
      covers: [{ streamKey, throughUnit: 2 }],
    });
    const gappedEvidence: ScopedEvidence = {
      ...evidence,
      facts: new Map([
        ...evidence.facts,
        [
          afterGapId,
          {
            ...fixture.fact,
            sourceUnitId: afterGapId,
            workScopeId,
            streamKey,
            range: { first: 2, last: 2 },
          },
        ],
      ]),
    };

    expect([
      fixture.decide({
        evidence,
        authority,
        candidate: decodeCandidate({
          ...candidate,
          covers: [{ streamKey, throughUnit: 1 }],
        }),
      }),
      fixture.decide({ candidate, evidence, authority }),
      fixture.decide({ candidate: gappedCandidate, evidence: gappedEvidence, authority }),
      fixture.decide({
        candidate: decodeCandidate({
          ...gappedCandidate,
          gaps: [{ streamKey, range: { first: 1, last: 1 }, reason: "not-captured" }],
        }),
        evidence: gappedEvidence,
        authority,
      }),
    ]).toEqual([
      { kind: "reject", reason: "ineligible-evidence" },
      {
        kind: "publish",
        write: {
          kind: "working-snapshot",
          workScope: {
            sharedProjectId: "project-one",
            workScopeId: "work-one",
            environmentId: "environment-one",
            threadId: null,
            branch: "feature-one",
            label: "Feature one",
          },
          summary: "The implementation uses pnpm.",
          covers: [{ streamKey: "stream-one", throughUnit: 0 }],
          gaps: [],
          acceptedPlan: { recordId: "accepted-plan", revision: 4 },
        },
      },
      { kind: "reject", reason: "ineligible-evidence" },
      {
        kind: "publish",
        write: {
          kind: "working-snapshot",
          workScope: {
            sharedProjectId: "project-one",
            workScopeId: "work-one",
            environmentId: "environment-one",
            threadId: null,
            branch: "feature-one",
            label: "Feature one",
          },
          summary: "The implementation uses pnpm.",
          covers: [{ streamKey: "stream-one", throughUnit: 2 }],
          gaps: [
            {
              streamKey: "stream-one",
              range: { first: 1, last: 1 },
              reason: "not-captured",
            },
          ],
          acceptedPlan: { recordId: "accepted-plan", revision: 4 },
        },
      },
    ]);
  });

  it("previews exact suppressed units and collateral without deleting other memories [control:sc-collateral-preview]", () => {
    const sharedUnit = decodeSourceUnitId("thread-item-one");
    const otherUnit = decodeSourceUnitId("thread-item-two");
    const target = {
      ref: decodeRecordRef({ recordId: "forget-this", revision: 1 }),
      evidence: [{ sourceUnitId: sharedUnit }, { sourceUnitId: sharedUnit }],
    };
    const others = [
      {
        ref: decodeRecordRef({ recordId: "shared-only", revision: 2 }),
        evidence: [{ sourceUnitId: sharedUnit }],
      },
      {
        ref: decodeRecordRef({ recordId: "also-supported", revision: 3 }),
        evidence: [{ sourceUnitId: sharedUnit }, { sourceUnitId: otherUnit }],
      },
      {
        ref: decodeRecordRef({ recordId: "unrelated", revision: 1 }),
        evidence: [{ sourceUnitId: otherUnit }],
      },
      target,
    ];

    expect(planForget(target, others)).toEqual({
      units: [{ sourceUnitId: "thread-item-one" }],
      collateral: [
        {
          record: { recordId: "shared-only", revision: 2 },
          outcome: "remains-without-evidence",
        },
        {
          record: { recordId: "also-supported", revision: 3 },
          outcome: "keeps-other-support",
        },
      ],
    });

    const targetTwo = {
      ref: decodeRecordRef({ recordId: "forget-second", revision: 1 }),
      evidence: [{ sourceUnitId: otherUnit }],
    };
    expect(planForgetBatch([target, targetTwo], [...others, targetTwo])).toEqual({
      units: [{ sourceUnitId: "thread-item-one" }, { sourceUnitId: "thread-item-two" }],
      collateral: [
        {
          record: { recordId: "shared-only", revision: 2 },
          outcome: "remains-without-evidence",
        },
        {
          record: { recordId: "also-supported", revision: 3 },
          outcome: "remains-without-evidence",
        },
        {
          record: { recordId: "unrelated", revision: 1 },
          outcome: "remains-without-evidence",
        },
      ],
    });
  });

  it("matches corrections by scoped fingerprint, superseded fingerprint, or supersedes id without blocking unrelated memories [control:sco-s3-legacy-correction]", () => {
    const projectA = {
      _tag: "project" as const,
      sharedProjectId: decodeSharedProjectId("project-a"),
    };
    const projectB = {
      _tag: "project" as const,
      sharedProjectId: decodeSharedProjectId("project-b"),
    };
    const fpA = decodeContentDigest("1".repeat(64));
    const fpB = decodeContentDigest("2".repeat(64));
    const fpUnrelated = decodeContentDigest("3".repeat(64));

    expect(
      candidateFingerprintText(
        decodeCandidate({
          _tag: "memory",
          scope: projectA,
          claim: "  Use   pnpm  ",
          certainty: "clear",
          evidence: [{ sourceUnitId: "source-one" }],
          supersedes: null,
        }),
      ),
    ).toBe(claimFingerprintText(projectA, "Use pnpm"));
    expect(claimFingerprintText(projectA, "Use pnpm")).not.toBe(
      claimFingerprintText(projectB, "Use pnpm"),
    );

    const legacyTombstoned: CorrectionMatchCandidate = {
      ref: decodeRecordRef({ recordId: "corr-legacy", revision: 1 }),
      scope: projectA,
      changedAt: decodeAccountRevision(2),
      statement: "Use pnpm instead of npm.",
      claimFingerprint: null,
      supersedes: decodeRecordRef({ recordId: "mem-tombstoned", revision: 1 }).recordId,
      supersededClaimFingerprint: null,
    };
    const otherScopeCorrection: CorrectionMatchCandidate = {
      ref: decodeRecordRef({ recordId: "corr-other-project", revision: 1 }),
      scope: projectB,
      changedAt: decodeAccountRevision(5),
      statement: "Use bun.",
      claimFingerprint: fpB,
      supersedes: null,
      supersededClaimFingerprint: null,
    };
    const unrelatedSameScope: CorrectionMatchCandidate = {
      ref: decodeRecordRef({ recordId: "corr-unrelated", revision: 1 }),
      scope: projectA,
      changedAt: decodeAccountRevision(4),
      statement: "Keep migrations additive.",
      claimFingerprint: fpUnrelated,
      supersedes: null,
      supersededClaimFingerprint: null,
    };
    const all = [legacyTombstoned, otherScopeCorrection, unrelatedSameScope];

    // Legacy null-fingerprint correction still matches by supersedes even when superseded record is tombstoned.
    expect(
      correctionFor(
        {
          scope: projectA,
          claim: "Use npm.",
          claimFingerprint: fpA,
          supersedes: legacyTombstoned.supersedes,
        },
        all,
      ),
    ).toEqual({
      ref: legacyTombstoned.ref,
      scope: projectA,
      changedAt: decodeAccountRevision(2),
      relation: "contradicts",
    });

    // Unrelated candidate in projectA is NOT blocked by unrelatedSameScope or otherScopeCorrection.
    expect(
      correctionFor(
        { scope: projectA, claim: "Run tests with vp.", claimFingerprint: fpA, supersedes: null },
        all,
      ),
    ).toBeNull();

    // Equal claim text in another scope does not cross project boundaries.
    expect(
      correctionFor(
        { scope: projectA, claim: "Use bun.", claimFingerprint: fpB, supersedes: null },
        all,
      ),
    ).toBeNull();
  });
});
