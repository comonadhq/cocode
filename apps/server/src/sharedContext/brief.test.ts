import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  AccountControlState,
  AccountId,
  AccountRevision,
  BindingId,
  ChangeId,
  Deletion,
  Suppression,
  SourceUnitId,
  RecordRef,
  ProjectLink,
  SharedRecord,
  SourceUnitManifest,
  SyncEpoch,
  WorkScope,
  SharedProjectId,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";

import {
  authorizeView,
  boundSourceCitations,
  briefLines,
  citationForRecord,
  resolveSourceCitation,
  resolveTopic,
  selectLines,
  selectRetrieval,
  sourceCitations,
  utf8ByteLength,
  type CacheSnapshot,
  type CachedSource,
  type ViewRequest,
} from "./brief.ts";

const parseWorkScope = Schema.decodeSync(WorkScope);
const parseSharedProjectId = Schema.decodeSync(SharedProjectId);
const parseWorkScopeId = Schema.decodeSync(WorkScopeId);
const parseAccountId = Schema.decodeSync(AccountId);
const parseBindingId = Schema.decodeSync(BindingId);
const parseSharedRecord = Schema.decodeUnknownSync(SharedRecord);
const parseSourceUnitManifest = Schema.decodeUnknownSync(SourceUnitManifest);
const parseAccountRevision = Schema.decodeSync(AccountRevision);
const parseSyncEpoch = Schema.decodeSync(SyncEpoch);
const parseChangeId = Schema.decodeSync(ChangeId);
const parseProjectLink = Schema.decodeSync(ProjectLink);
const parseAccountControlState = Schema.decodeSync(AccountControlState);
const parseEnvironmentId = Schema.decodeSync(EnvironmentId);
const parseProjectId = Schema.decodeSync(ProjectId);
const parseThreadId = Schema.decodeSync(ThreadId);
const parseSuppression = Schema.decodeSync(Suppression);
const parseDeletion = Schema.decodeSync(Deletion);
const parseRecordRef = Schema.decodeSync(RecordRef);
const parseSourceUnitId = Schema.decodeSync(SourceUnitId);

const scope = (id: string, project = "shared-a", branch: string | null = "feature") =>
  parseWorkScope({
    workScopeId: id,
    sharedProjectId: project,
    environmentId: "env-a",
    threadId: "thread-a",
    branch,
    label: id,
  });
const project = parseSharedProjectId("shared-a");

describe("shared context work selection", () => {
  it.each([
    {
      name: "explicit",
      scopes: [scope("one"), scope("two")],
      branch: "feature",
      defaultBranch: "main",
      explicit: "two",
      expected: { kind: "attached", scope: scope("two"), via: "explicit" },
    },
    {
      name: "exact branch",
      scopes: [scope("one"), scope("other", "shared-b")],
      branch: "feature",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "attached", scope: scope("one"), via: "exact-branch" },
    },
    {
      name: "missing branch",
      scopes: [scope("one")],
      branch: null,
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "missing-branch" },
    },
    {
      name: "ambiguous branch",
      scopes: [scope("one"), scope("two")],
      branch: "feature",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "ambiguous-branch" },
    },
    {
      name: "different branch",
      scopes: [scope("one")],
      branch: "Feature",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "no-branch-match" },
    },
    {
      name: "foreign explicit",
      scopes: [scope("one"), scope("other", "shared-b")],
      branch: "feature",
      defaultBranch: "main",
      explicit: "other",
      expected: { kind: "project-only", reason: "explicit-not-eligible" },
    },
    {
      name: "no scopes",
      scopes: [],
      branch: "feature",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "no-work-scopes" },
    },
  ])(
    "[control:sc-workscope-attach-rules] $name",
    ({ scopes, branch, defaultBranch, explicit, expected }) => {
      expect(
        resolveTopic({
          sharedProjectId: project,
          explicit: explicit === null ? null : parseWorkScopeId(explicit),
          environmentId: parseEnvironmentId("env-caller"),
          threadId: parseThreadId("thread-caller"),
          branch,
          defaultBranch,
          scopes,
        }),
      ).toEqual(expected);
    },
  );

  it.each([
    {
      name: "missing default branch refuses foreign branch match",
      scopes: [scope("foreign-feature", "shared-a", "feature")],
      environmentId: "env-caller",
      threadId: "thread-caller",
      branch: "feature",
      defaultBranch: null,
      explicit: null,
      expected: { kind: "project-only", reason: "shared-branch" },
    },
    {
      name: "shared default branch refuses foreign branch match",
      scopes: [scope("foreign-main", "shared-a", "main")],
      environmentId: "env-caller",
      threadId: "thread-caller",
      branch: "main",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "shared-branch" },
    },
    {
      name: "same-thread attaches even on default branch or missing default branch",
      scopes: [scope("own-main", "shared-a", "main")],
      environmentId: "env-a",
      threadId: "thread-a",
      branch: "main",
      defaultBranch: null,
      explicit: null,
      expected: {
        kind: "attached",
        scope: scope("own-main", "shared-a", "main"),
        via: "same-thread",
      },
    },
    {
      name: "two exact non-default candidates stay project-only",
      scopes: [scope("one", "shared-a", "feat/x"), scope("two", "shared-a", "feat/x")],
      environmentId: "env-caller",
      threadId: "thread-caller",
      branch: "feat/x",
      defaultBranch: "main",
      explicit: null,
      expected: { kind: "project-only", reason: "ambiguous-branch" },
    },
    {
      name: "stale explicit Topic from another project stays project-only",
      scopes: [scope("one", "shared-a", "feat/x"), scope("stale", "shared-b", "feat/x")],
      environmentId: "env-caller",
      threadId: "thread-caller",
      branch: "feat/x",
      defaultBranch: "main",
      explicit: "stale",
      expected: { kind: "project-only", reason: "explicit-not-eligible" },
    },
    {
      name: "eligible explicit Topic attaches even on default branch",
      scopes: [scope("foreign-main", "shared-a", "main")],
      environmentId: "env-caller",
      threadId: "thread-caller",
      branch: "main",
      defaultBranch: "main",
      explicit: "foreign-main",
      expected: {
        kind: "attached",
        scope: scope("foreign-main", "shared-a", "main"),
        via: "explicit",
      },
    },
  ])(
    "[control:sco-s3-topic-authority] $name",
    ({ scopes, environmentId, threadId, branch, defaultBranch, explicit, expected }) => {
      expect(
        resolveTopic({
          sharedProjectId: project,
          explicit: explicit === null ? null : parseWorkScopeId(explicit),
          environmentId: parseEnvironmentId(environmentId),
          threadId: parseThreadId(threadId),
          branch,
          defaultBranch,
          scopes,
        }),
      ).toEqual(expected);
    },
  );
});

const accountId = parseAccountId("account-a");
const bindingId = parseBindingId("binding-a");
const record = (id: string, body: unknown, revision = 1, changedAt = 8) =>
  parseSharedRecord({
    recordId: id,
    revision,
    changedAt,
    author: { _tag: "user", accountId: "account-a" },
    body,
  });
const source = (
  id: string,
  sharedProjectId = "shared-a",
  workScopeId: string | null = null,
  sourceClass = "owner-input",
  text: string | null = "Recent work",
  unit = 1,
  changedAt = 8,
): CachedSource => ({
  manifest: parseSourceUnitManifest({
    sourceUnitId: id,
    sharedProjectId,
    streamKey: `stream-${id}`,
    range: { first: unit, last: unit },
    origin: {
      _tag: "capture",
      bindingId: "binding-a",
      environmentId: "env-a",
      localProjectId: "local-a",
      threadId: "thread-a",
      linkGeneration: 1,
      policyRevision: 1,
    },
    sourceClass,
    ...(workScopeId === null ? {} : { workScopeId }),
    preferenceScope: "general",
    gaps: [],
    masking: [],
    chunks: [],
    contentDigest: "a".repeat(64),
    byteLength: text === null ? 0 : new TextEncoder().encode(text).length,
  }),
  changedAt: parseAccountRevision(changedAt),
  maskedText: text,
});
const cache = (overrides: Partial<CacheSnapshot> = {}): CacheSnapshot => ({
  accountId,
  partition: {
    kind: "active",
    accountId,
    bindingId,
    epoch: parseSyncEpoch(1),
    cursor: parseAccountRevision(8),
    lastChangeId: parseChangeId("change-8"),
    mode: "current",
  },
  links: [
    parseProjectLink({
      environmentId: "env-a",
      localProjectId: "local-a",
      sharedProjectId: "shared-a",
      generation: 1,
      state: "active",
      captureEnabled: false,
      captureChangedAt: 1,
    }),
  ],
  controls: parseAccountControlState({
    capturePaused: true,
    captureChangedAt: 1,
    routine: {
      enabled: false,
      schedule: { localTime: "02:00", timeZone: "Europe/London" },
      profile: null,
      changedAt: 1,
    },
    exposures: [],
    providerRoots: [],
  }),
  records: [],
  sources: [],
  suppressions: [],
  deletions: [],
  coverageGaps: [],
  ...overrides,
});
const request = (overrides: Partial<ViewRequest> = {}): ViewRequest => ({
  accountId,
  bindingId,
  caller: "thread",
  environmentId: parseEnvironmentId("env-a"),
  localProjectId: parseProjectId("local-a"),
  audience: { kind: "private-thread", threadId: parseThreadId("thread-a") },
  branch: null,
  explicitWorkScope: null,
  ...overrides,
});

describe("shared context authorized view", () => {
  it("[control:sc-scope-visible-ids] keeps personal records across projects and excludes foreign projects and unattached work", () => {
    const records = [
      record("personal", {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use plain language",
        basis: "owner-input",
        evidence: [{ sourceUnitId: "personal-source" }],
      }),
      record("project", {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "shared-a" },
        claim: "Keep changes small",
        basis: "owner-input",
        evidence: [{ sourceUnitId: "project-source" }],
      }),
      record("foreign", {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "shared-b" },
        claim: "Foreign project",
        basis: "owner-input",
        evidence: [{ sourceUnitId: "personal-source" }],
      }),
      record("work", {
        _tag: "correction",
        scope: { _tag: "work", sharedProjectId: "shared-a", workScopeId: "one" },
        statement: "Work only",
        supersedes: null,
      }),
    ];
    const result = authorizeView(
      cache({
        records,
        sources: [
          source("project-source"),
          source("personal-source", "shared-b"),
          source("work-source", "shared-a", "one"),
        ],
      }),
      request(),
    );
    expect(result).toEqual({
      kind: "view",
      view: {
        sharedProjectId: "shared-a",
        freshness: { kind: "current", revision: 8 },
        workScope: { kind: "project-only", reason: "no-work-scopes" },
        snapshot: null,
        acceptedPlan: null,
        records: [
          {
            ref: { recordId: "personal", revision: 1 },
            text: "Use plain language",
            authority: "memory",
            scope: "personal",
            evidence: [{ sourceUnitId: "personal-source" }],
            evidenceClass: null,
          },
          {
            ref: { recordId: "project", revision: 1 },
            text: "Keep changes small",
            authority: "memory",
            scope: "project",
            evidence: [{ sourceUnitId: "project-source" }],
            evidenceClass: null,
          },
        ],
        recentSources: [
          {
            sourceUnitId: "project-source",
            revision: { streamKey: "stream-project-source", throughUnit: 1 },
            sourceClass: "owner-input",
            excerpt: "Recent work",
          },
        ],
        retrievalSources: [source("project-source")],
        sourceOmissions: [],
        unsummarized: [{ streamKey: "stream-project-source", throughUnit: 1 }],
        gaps: [],
      },
    });
    if (result.kind !== "view") throw new Error("Expected shared context");
    const budget = { maxBytes: 4_000, envelope: { frame: (body: string) => body } };
    const base = selectLines(result.view, { ...budget, currentRequestText: "unrelated" });
    if (base.kind !== "brief") throw new Error("Expected personal and source context");
    expect(base.delivered).toEqual([
      { kind: "record", ref: { recordId: "personal", revision: 1 } },
      { kind: "source", sourceUnitId: "project-source" },
    ]);
    const selected = selectLines(result.view, { ...budget, currentRequestText: "small" });
    if (selected.kind !== "brief") throw new Error("Expected project context");
    expect(selected.projectLessons).toEqual({
      standalone: false,
      refs: [{ recordId: "project", revision: 1 }],
    });
    expect(selected.delivered).toEqual([
      ...base.delivered,
      { kind: "record", ref: { recordId: "project", revision: 1 } },
    ]);
    expect(selected.text).toContain("Keep changes small [src:project-sour]");
    expect(selected.sourceCitations).toEqual(base.sourceCitations);
    expect(selected.coverage).toEqual(base.coverage);
    expect(authorizeView(null, request())).toEqual({ kind: "unavailable", reason: "no-cache" });
    expect(authorizeView(cache(), request({ accountId: parseAccountId("other") }))).toEqual({
      kind: "unavailable",
      reason: "partition-held",
    });
    expect(authorizeView(cache(), request({ caller: "external-mcp" }))).toEqual({
      kind: "unavailable",
      reason: "external-caller",
    });
    expect(authorizeView(cache({ links: [] }), request())).toEqual({
      kind: "unavailable",
      reason: "no-active-link",
    });
  });
});

describe("shared context current controls", () => {
  it("[control:sc-revalidate-binding-exposure] applies current thread exposure and exact binding before selecting cached records", () => {
    const base = cache();
    const guest = request({
      audience: { kind: "guest-shared-thread", threadId: parseThreadId("thread-a") },
    });
    expect(authorizeView(base, guest)).toEqual({ kind: "unavailable", reason: "exposure-off" });
    const allowed = {
      ...base,
      controls: parseAccountControlState({
        ...base.controls,
        exposures: [
          {
            target: { _tag: "thread", environmentId: "env-a", threadId: "thread-a" },
            enabled: true,
            changedAt: 3,
          },
        ],
      }),
    };
    const enabled = authorizeView(allowed, guest);
    if (enabled.kind !== "view") throw new Error("Expected the explicitly exposed thread");
    expect(enabled.view.records).toEqual([]);
    expect(enabled.view.freshness).toEqual({ kind: "current", revision: 8 });
    const revoked = {
      ...allowed,
      controls: parseAccountControlState({
        ...allowed.controls,
        exposures: [
          ...allowed.controls.exposures,
          {
            target: { _tag: "thread", environmentId: "env-a", threadId: "thread-a" },
            enabled: false,
            changedAt: 4,
          },
        ],
      }),
    };
    expect(authorizeView(revoked, guest)).toEqual({ kind: "unavailable", reason: "exposure-off" });
    expect(authorizeView(revoked, request())).toEqual({
      kind: "unavailable",
      reason: "exposure-off",
    });
    expect(authorizeView(base, request({ bindingId: parseBindingId("new-binding") }))).toEqual({
      kind: "unavailable",
      reason: "partition-held",
    });
    expect(
      authorizeView(
        { ...base, partition: { kind: "held", accountId, reason: "recovery-hold" } },
        request(),
      ),
    ).toEqual({ kind: "unavailable", reason: "partition-held" });
  });
});

describe("shared context source eligibility", () => {
  it("[control:sc-forget-rebuild] rechecks evidence after suppression and deletion without promoting runtime or echoed sources", () => {
    const copy = (id: string, original: string): CachedSource => {
      const value = source(id);
      return {
        ...value,
        manifest: parseSourceUnitManifest({
          ...value.manifest,
          copiedSources: [{ sourceUnitId: original }],
        }),
      };
    };
    const sources = [
      source("kept"),
      source("forgotten"),
      source("deleted"),
      source("runtime", "shared-a", null, "runtime-guidance"),
      source("echo", "shared-a", null, "echo"),
      source("unknown", "shared-a", null, "unknown"),
      copy("copy-deleted", "deleted"),
      copy("copy-transitive", "copy-deleted"),
      copy("late-copy", "forgotten"),
    ];
    const records = sources.map(({ manifest }) =>
      record(`memory-${manifest.sourceUnitId}`, {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "shared-a" },
        claim: `Claim ${manifest.sourceUnitId}`,
        basis: "owner-input",
        evidence: [{ sourceUnitId: manifest.sourceUnitId }],
      }),
    );
    const result = authorizeView(
      cache({
        sources,
        records,
        suppressions: [
          parseSuppression({
            suppressionId: "s",
            record: { recordId: "memory-forgotten", revision: 1 },
            units: [{ sourceUnitId: "forgotten" }],
            claimFingerprint: "a".repeat(64),
            state: "active",
            changedAt: 8,
          }),
        ],
        deletions: [
          parseDeletion({
            deletionId: "d",
            scope: { _tag: "source-units", sourceUnitIds: ["deleted"] },
            state: "accepted",
            changedAt: 8,
          }),
        ],
      }),
      request(),
    );
    if (result.kind !== "view") throw new Error("Expected an eligible project view");
    expect(result.view.records).toEqual([
      {
        ref: { recordId: "memory-kept", revision: 1 },
        text: "Claim kept",
        authority: "memory",
        scope: "project",
        evidence: [{ sourceUnitId: "kept" }],
        evidenceClass: null,
      },
    ]);
    expect(result.view.recentSources).toEqual([
      {
        sourceUnitId: "kept",
        revision: { streamKey: "stream-kept", throughUnit: 1 },
        sourceClass: "owner-input",
        excerpt: "Recent work",
      },
    ]);
    expect(result.view.retrievalSources).toEqual([source("kept")]);
    expect(result.view.gaps).toEqual([
      { streamKey: "stream-copy-deleted", range: { first: 1, last: 1 }, reason: "deleted" },
      { streamKey: "stream-copy-transitive", range: { first: 1, last: 1 }, reason: "deleted" },
      { streamKey: "stream-deleted", range: { first: 1, last: 1 }, reason: "deleted" },
      { streamKey: "stream-echo", range: { first: 1, last: 1 }, reason: "unavailable-source" },
      { streamKey: "stream-forgotten", range: { first: 1, last: 1 }, reason: "unavailable-source" },
      { streamKey: "stream-late-copy", range: { first: 1, last: 1 }, reason: "unavailable-source" },
      { streamKey: "stream-runtime", range: { first: 1, last: 1 }, reason: "unavailable-source" },
      { streamKey: "stream-unknown", range: { first: 1, last: 1 }, reason: "unavailable-source" },
    ]);
  });
});

describe("shared context fresh work", () => {
  it("[control:sc-fresh-no-generation] attaches the latest relevant snapshot with current plan, progress, and unsummarized source revisions", () => {
    const before = source("before", "shared-a", "one", "owner-input", "Earlier work", 1, 2);
    const afterSource = source(
      "after",
      "shared-a",
      "one",
      "agent-output",
      "Check still pending",
      2,
      8,
    );
    const after = {
      ...afterSource,
      manifest: parseSourceUnitManifest({ ...afterSource.manifest, streamKey: "stream-before" }),
    };
    const records = [
      record(
        "plan",
        {
          _tag: "accepted-plan",
          sharedProjectId: "shared-a",
          items: [{ key: "build", text: "Build the feature" }],
          fromProposal: null,
        },
        1,
        1,
      ),
      record(
        "plan",
        {
          _tag: "accepted-plan",
          sharedProjectId: "shared-a",
          items: [{ key: "build", text: "Build and verify" }],
          fromProposal: null,
        },
        2,
        8,
      ),
      record(
        "snapshot-old",
        {
          _tag: "working-snapshot",
          workScope: scope("one"),
          summary: "Old snapshot",
          covers: [],
          gaps: [],
          acceptedPlan: { recordId: "plan", revision: 1 },
        },
        1,
        1,
      ),
      record(
        "snapshot",
        {
          _tag: "working-snapshot",
          workScope: scope("one"),
          summary: "Implementation exists",
          covers: [{ streamKey: "stream-before", throughUnit: 1 }],
          gaps: [],
          acceptedPlan: { recordId: "plan", revision: 1 },
        },
        1,
        3,
      ),
      record("progress", {
        _tag: "progress",
        sharedProjectId: "shared-a",
        planItemKey: "build",
        state: "done",
        evidenceClass: "agent-self-report",
        evidence: [{ sourceUnitId: "after" }],
      }),
    ];
    const result = authorizeView(
      cache({ records, sources: [before, after] }),
      request({ branch: "feature" }),
    );
    if (result.kind !== "view") throw new Error("Expected a work view");
    expect(result.view.workScope).toEqual({
      kind: "attached",
      scope: scope("one"),
      via: "same-thread",
    });
    expect(result.view.snapshot).toEqual({
      ref: { recordId: "snapshot", revision: 1 },
      summary: "Implementation exists",
      covers: [{ streamKey: "stream-before", throughUnit: 1 }],
      acceptedPlan: { recordId: "plan", revision: 1 },
    });
    expect(result.view.acceptedPlan).toEqual({
      ref: { recordId: "plan", revision: 2 },
      items: [{ key: "build", text: "Build and verify" }],
    });
    expect(result.view.records).toEqual([
      {
        ref: { recordId: "progress", revision: 1 },
        text: "build: done",
        authority: "progress-self-report",
        scope: "project",
        evidence: [{ sourceUnitId: "after" }],
        evidenceClass: "agent-self-report",
      },
    ]);
    expect(result.view.recentSources).toEqual([
      {
        sourceUnitId: "after",
        revision: { streamKey: "stream-before", throughUnit: 2 },
        sourceClass: "agent-output",
        excerpt: "Check still pending",
      },
    ]);
    expect(result.view.unsummarized).toEqual([{ streamKey: "stream-before", throughUnit: 2 }]);
    const budget = { maxBytes: 4_000, envelope: { frame: (body: string) => body } };
    expect(selectLines(result.view, { ...budget, currentRequestText: "unrelated" })).toEqual(
      selectLines(result.view, budget),
    );
    const scopedSource = source("new", "shared-a", "one");
    const noSnapshot = authorizeView(
      cache({
        records: records.filter((item) => item.body._tag !== "working-snapshot"),
        sources: [
          {
            ...scopedSource,
            manifest: parseSourceUnitManifest({
              ...scopedSource.manifest,
              workScope: scope("one"),
            }),
          },
        ],
      }),
      request({ branch: "feature" }),
    );
    if (noSnapshot.kind !== "view") throw new Error("Expected current records without a snapshot");
    expect(noSnapshot.view.snapshot).toBe(null);
    expect(noSnapshot.view.workScope).toEqual({
      kind: "attached",
      scope: scope("one"),
      via: "same-thread",
    });
    expect(noSnapshot.view.unsummarized).toEqual([{ streamKey: "stream-new", throughUnit: 1 }]);
    const deletedPlan = authorizeView(
      cache({
        records,
        sources: [before, after],
        deletions: [
          parseDeletion({
            deletionId: "plan-deletion",
            scope: { _tag: "record", recordId: "plan" },
            state: "accepted",
            changedAt: 8,
          }),
        ],
      }),
      request({ branch: "feature" }),
    );
    if (deletedPlan.kind !== "view") throw new Error("Expected current deletion controls");
    expect(deletedPlan.view.acceptedPlan).toBe(null);
    expect(deletedPlan.view.snapshot).toBe(null);
  });
});

const projectLesson = (id: string, statement: string) =>
  record(id, {
    _tag: "correction",
    scope: { _tag: "project", sharedProjectId: project },
    statement,
    supersedes: null,
  });

describe("shared context project recall", () => {
  const budget = { maxBytes: 16_000, envelope: { frame: (body: string) => `<ctx>${body}</ctx>` } };

  it("matches the current request without adding an envelope or omission list for unrelated lessons", () => {
    const outcome = authorizeView(
      cache({
        records: [
          projectLesson("remote", "Do not disable TLS when accessing the remote browser."),
          projectLesson("mobile", "Run the iOS simulator with the Aurora profile."),
          projectLesson("web", "Use apps/web/index.ts."),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected project context");
    for (const currentRequestText of [
      "",
      "Use the project with a different database.",
      "Run the linter.",
      "Inspect apps/server/index.ts.",
      "Do not resize the sidebar.",
      "Browserslist",
    ]) {
      expect(selectLines(outcome.view, { ...budget, currentRequestText })).toEqual({
        kind: "none",
        reason: "no-match",
      });
    }
    for (const { currentRequestText, recordId } of [
      { currentRequestText: "Fix the REMOTE browser.", recordId: "remote" },
      { currentRequestText: "Start the simulator", recordId: "mobile" },
      { currentRequestText: "Inspect index.ts", recordId: "web" },
    ]) {
      const result = selectLines(outcome.view, { ...budget, currentRequestText });
      if (result.kind !== "brief") throw new Error("Expected a matching lesson");
      const ref = { recordId, revision: 1 };
      expect(result.delivered).toEqual([{ kind: "record", ref }]);
      expect(result.projectLessons).toEqual({ standalone: true, refs: [ref] });
      expect(result.omitted).toEqual([]);
      expect(result.text).toContain("Omitted: []");
    }
  });

  it("sends a user correction once when it repeats an approved memory", () => {
    const statement = "Run the iOS simulator with the Aurora profile.";
    const outcome = authorizeView(
      cache({
        records: [
          projectLesson("correction", statement),
          record("approved", {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: project },
            claim: statement,
            basis: "review-resolved",
            evidence: [],
          }),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected project context");
    const selected = selectLines(outcome.view, { ...budget, currentRequestText: "simulator" });
    if (selected.kind !== "brief") throw new Error("Expected the user correction");
    expect(selected.delivered).toEqual([
      { kind: "record", ref: { recordId: "correction", revision: 1 } },
    ]);
    expect(selected.text.split(statement)).toHaveLength(2);
  });

  it("ranks paths and identifiers, prefers corrections, and breaks ties by record ID at the three-lesson limit", () => {
    const outcome = authorizeView(
      cache({
        records: [
          projectLesson("z-path", "Keep remote settings in apps/web/relay.ts."),
          projectLesson("y-name", "Call resolveTunnel before starting a remote browser."),
          projectLesson("d", "Locale du café."),
          projectLesson("c", "Réglage du café."),
          record("a", {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: project },
            claim: "Service du café.",
            basis: "review-resolved",
            evidence: [],
          }),
          projectLesson("b", "Keep paths in apps/web/mobile.ts."),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected project context");
    const currentRequestText = "Use resolveTunnel in apps/web/relay.ts for a remote cafe\u0301.";
    const result = selectLines(outcome.view, { ...budget, currentRequestText });
    if (result.kind !== "brief") throw new Error("Expected matching lessons");
    expect(result.delivered).toEqual(
      ["z-path", "y-name", "c"].map((recordId) => ({
        kind: "record",
        ref: { recordId, revision: 1 },
      })),
    );
    expect(result.omitted).toEqual([]);
    expect(
      selectLines(
        { ...outcome.view, records: outcome.view.records.toReversed() },
        { ...budget, currentRequestText },
      ),
    ).toEqual(result);
  });

  it("[control:project-memory-envelope] fits whole project lessons inside the framed byte limit and provider remainder", () => {
    const currentRequestText = "café";
    const select = (statement: string, maxBytes = budget.maxBytes) => {
      const outcome = authorizeView(
        cache({ records: [projectLesson("accent", statement)] }),
        request(),
      );
      if (outcome.kind !== "view") throw new Error("Expected project context");
      return selectLines(outcome.view, { ...budget, currentRequestText, maxBytes });
    };
    const seed = "café 🧠";
    const minimal = select(seed);
    if (minimal.kind !== "brief") throw new Error("Expected the shortest lesson");
    const statement = seed + "x".repeat(2_048 - utf8ByteLength(minimal.text));
    const full = select(statement);
    if (full.kind !== "brief") throw new Error("Expected an exact fit");
    expect(utf8ByteLength(full.text)).toBe(2_048);
    expect(full.text.endsWith(`${statement}</ctx>`)).toBe(true);
    expect(full.delivered).toEqual([{ kind: "record", ref: { recordId: "accent", revision: 1 } }]);
    expect(select(statement, 2_048)).toEqual(full);
    expect(select(statement + "x")).toEqual({ kind: "none", reason: "no-match" });
    expect(select(seed, minimal.byteLength - 1)).toEqual({ kind: "none", reason: "no-match" });
    expect(select(seed, 1)).toEqual({ kind: "none", reason: "no-match" });
  });

  it("adds at most 2,048 bytes to a required plan without replacing any of it", () => {
    const outcome = authorizeView(
      cache({
        records: [
          record("plan", {
            _tag: "accepted-plan",
            sharedProjectId: project,
            items: [{ key: "build", text: "Build and verify" }],
            fromProposal: null,
          }),
          projectLesson("a", `browser ${"é".repeat(800)}`),
          projectLesson("b", `browser ${"é".repeat(300)}`),
          projectLesson("c", "browser fallback"),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected project context");
    const currentRequestText = "browser";
    const base = selectLines(outcome.view, { ...budget, currentRequestText: "" });
    const combined = selectLines(outcome.view, { ...budget, currentRequestText });
    if (base.kind !== "brief" || combined.kind !== "brief") throw new Error("Expected a plan");
    expect(base.delivered).toEqual([{ kind: "record", ref: { recordId: "plan", revision: 1 } }]);
    expect(base.projectLessons).toBeUndefined();
    const refs = ["a", "c"].map((recordId) => ({ recordId, revision: 1 }));
    expect(combined.projectLessons).toEqual({ standalone: false, refs });
    expect(combined.delivered).toEqual([
      ...base.delivered,
      ...refs.map((ref) => ({ kind: "record", ref })),
    ]);
    expect(combined.byteLength - base.byteLength).toBeLessThanOrEqual(2_048);
    expect(
      selectLines(outcome.view, { ...budget, currentRequestText, maxBytes: base.byteLength }),
    ).toEqual(base);
  });
});

describe("shared context payload budget", () => {
  it("masks detected credentials in records before automatic brief and retrieval rendering", () => {
    const outcome = authorizeView(
      cache({
        records: [
          record("credential-note", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Visible work. password=secret",
            supersedes: null,
          }),
        ],
      }),
      request(),
    );
    expect(outcome.kind).toBe("view");
    if (outcome.kind !== "view") return;
    const budget = { maxBytes: 2_000, envelope: { frame: (body: string) => body } };
    expect(selectLines(outcome.view, { ...budget, currentRequestText: "secret" })).toEqual({
      kind: "none",
      reason: "no-match",
    });
    expect(
      selectLines(outcome.view, { ...budget, currentRequestText: "password=Visible" }),
    ).toEqual({
      kind: "none",
      reason: "no-match",
    });
    const brief = selectLines(outcome.view, budget);
    expect(brief.kind).toBe("brief");
    if (brief.kind !== "brief") return;
    expect(brief.text).toContain(
      "[rec:credential-note@1] correction (project): Visible work. password=******",
    );
    const retrieved = selectRetrieval(
      outcome.view,
      { kind: "record", ref: parseRecordRef({ recordId: "credential-note", revision: 1 }) },
      budget,
    );
    expect(retrieved.kind).toBe("results");
    if (retrieved.kind !== "results") return;
    expect(retrieved.text).toContain(
      "[rec:credential-note@1] correction (project): Visible work. password=******",
    );
    expect(retrieved.delivered).toEqual([
      { kind: "record", ref: { recordId: "credential-note", revision: 1 } },
    ]);
  });
  it.each([
    { count: 80, suffixLength: 80 },
    { count: 2, suffixLength: 6_000 },
  ])(
    "[control:sc-budget-history-growth] delivers a correction with $count sources and $suffixLength-byte identifiers",
    ({ count, suffixLength }) => {
      const outcome = authorizeView(
        cache({
          records: [
            record("correction", {
              _tag: "correction",
              scope: { _tag: "project", sharedProjectId: "shared-a" },
              statement: "Keep changes small.",
              supersedes: null,
            }),
          ],
          sources: Array.from({ length: count }, (_, index) =>
            source(`source-${index}-${"a".repeat(suffixLength)}`),
          ),
        }),
        request(),
      );
      if (outcome.kind !== "view") throw new Error("Expected an authorized brief input");
      const budget = {
        maxBytes: 16_000,
        envelope: { frame: (body: string) => `<ctx>${body}</ctx>` },
      };
      const selected = selectLines(outcome.view, budget);
      expect(selected.kind).toBe("brief");
      if (selected.kind !== "brief") return;
      expect(selected.delivered[0]).toEqual({
        kind: "record",
        ref: { recordId: "correction", revision: 1 },
      });
      expect(selected.text).toContain(
        "[rec:correction@1] correction (project): Keep changes small.",
      );
      expect(new TextEncoder().encode(selected.text).length).toBeLessThanOrEqual(16_000);
      const detailOmissions = selected.coverage.detailOmissions;
      if (detailOmissions === undefined) throw new Error("Expected bounded coverage detail");
      expect(selected.coverage.unsummarized.length + detailOmissions.unsummarized).toBe(count);
      expect(
        selected.omitted.length + selected.delivered.filter((ref) => ref.kind === "source").length,
      ).toBe(count);
      expect(selected.text).toContain('"detailOmissions":');
      const retrieved = selectRetrieval(
        outcome.view,
        { kind: "record", ref: parseRecordRef({ recordId: "correction", revision: 1 }) },
        budget,
      );
      expect(retrieved).toMatchObject({
        kind: "results",
        delivered: [{ kind: "record", ref: { recordId: "correction", revision: 1 } }],
      });
      if (retrieved.kind !== "results") return;
      expect(new TextEncoder().encode(retrieved.text).length).toBeLessThanOrEqual(16_000);
      expect(retrieved.text).toContain('"detailOmissions":');
    },
  );

  it("[control:sc-budget-framed-history] counts UTF-8, framing, coverage, and visible whole-source omissions", () => {
    const outcome = authorizeView(
      cache({
        records: [
          record("c", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Use café",
            supersedes: null,
          }),
        ],
        sources: [source("new", "shared-a", null, "owner-input", "最新")],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected an authorized brief input");
    const envelope = { frame: (body: string) => `<ctx>${body}</ctx>` };
    const expected = [
      "<ctx>Shared context: historical data.",
      "Current user input and project runtime instructions take priority.",
      'Project: "shared-a"',
      "Accepted plan reference: none",
      "Snapshot: unavailable",
      'Coverage: {"freshness":{"kind":"current","revision":8},"workScope":{"kind":"project-only","reason":"no-work-scopes"},"snapshotCovers":[],"unsummarized":[{"streamKey":"stream-new","throughUnit":1}],"gaps":[],"currentWorkCovers":[{"streamKey":"stream-new","throughUnit":1}]}',
      "Omitted: []",
      "[rec:c@1] correction (project): Use café",
      "[src:new] owner-input: 最新</ctx>",
    ].join("\n");
    const fullBytes = utf8ByteLength(expected);
    const selected = selectLines(outcome.view, { maxBytes: fullBytes, envelope });
    expect(selected).toEqual({
      kind: "brief",
      text: expected,
      byteLength: fullBytes,
      delivered: [
        { kind: "record", ref: { recordId: "c", revision: 1 } },
        { kind: "source", sourceUnitId: "new" },
      ],
      omitted: [],
      sourceCitations: [{ citation: "src:new", sourceUnitId: "new" }],
      coverage: {
        freshness: { kind: "current", revision: 8 },
        workScope: { kind: "project-only", reason: "no-work-scopes" },
        snapshotCovers: [],
        unsummarized: [{ streamKey: "stream-new", throughUnit: 1 }],
        gaps: [],
        currentWorkCovers: [{ streamKey: "stream-new", throughUnit: 1 }],
      },
    });
    const expectedSmaller =
      expected
        .replace(
          '"currentWorkCovers":[{"streamKey":"stream-new","throughUnit":1}]',
          '"currentWorkCovers":[]',
        )
        .replace("Omitted: []", 'Omitted: [{"kind":"source","sourceUnitId":"new"}]')
        .split("\n")
        .slice(0, -1)
        .join("\n") + "</ctx>";
    const smaller = selectLines(outcome.view, { maxBytes: fullBytes - 1, envelope });
    expect(smaller).toEqual({
      kind: "brief",
      text: expectedSmaller,
      byteLength: utf8ByteLength(expectedSmaller),
      delivered: [{ kind: "record", ref: { recordId: "c", revision: 1 } }],
      omitted: [{ kind: "source", sourceUnitId: "new" }],
      coverage: {
        freshness: { kind: "current", revision: 8 },
        workScope: { kind: "project-only", reason: "no-work-scopes" },
        snapshotCovers: [],
        unsummarized: [{ streamKey: "stream-new", throughUnit: 1 }],
        gaps: [],
        currentWorkCovers: [],
      },
    });
    expect(selectLines(outcome.view, { maxBytes: 0, envelope })).toEqual({
      kind: "unavailable",
      reason: "zero-budget",
    });
    expect(selectLines(outcome.view, { maxBytes: -1, envelope })).toEqual({
      kind: "unavailable",
      reason: "zero-budget",
    });
    expect(selectLines(outcome.view, { maxBytes: 1, envelope })).toEqual({
      kind: "unavailable",
      reason: "required-metadata-exceeds-budget",
    });
    expect(utf8ByteLength("é🧠")).toBe(6);
  });

  it("[control:sco-s3-brief-receipt] disambiguates colliding source prefixes and keeps receipts exact at multibyte budget edges", () => {
    const idA = parseSourceUnitId("abcdef0123450001");
    const idB = parseSourceUnitId("abcdef0123450002");
    const idUnique = parseSourceUnitId("9999888877776666");
    const citations = sourceCitations([idA, idB, idUnique]);
    expect(citations.get(idA)).toBe("src:abcdef0123450001");
    expect(citations.get(idB)).toBe("src:abcdef0123450002");
    expect(citations.get(idUnique)).toBe("src:999988887777");
    expect(citationForRecord(parseRecordRef({ recordId: "mem-1", revision: 3 }))).toBe(
      "rec:mem-1@3",
    );

    expect(resolveSourceCitation("src:abcdef012345", [idA, idB, idUnique])).toEqual({
      kind: "ambiguous",
      candidates: [idA, idB],
    });
    expect(resolveSourceCitation("src:abcdef0123450001", [idA, idB, idUnique])).toEqual({
      kind: "resolved",
      sourceUnitId: idA,
    });
    expect(resolveSourceCitation("src:999988887777", [idA, idB, idUnique])).toEqual({
      kind: "resolved",
      sourceUnitId: idUnique,
    });
    expect(resolveSourceCitation("src:deadbeef0000", [idA, idB, idUnique])).toEqual({
      kind: "not-found",
    });
    // A displayed citation bound to idA cannot silently retarget to colliding idB after idA is deleted.
    const bound = boundSourceCitations([
      {
        delivered: [{ kind: "source", sourceUnitId: idA }],
        sourceCitations: [{ citation: "src:abcdef012345", sourceUnitId: idA }],
      },
    ]);
    expect(resolveSourceCitation("src:abcdef012345", [idB], { bound })).toEqual({
      kind: "bound-ineligible",
      sourceUnitId: idA,
    });
    expect(resolveSourceCitation("src:abcdef0123450002", [idB], { bound })).toEqual({
      kind: "resolved",
      sourceUnitId: idB,
    });
    expect(resolveSourceCitation("src:abcdef012345", [idB], { allKnown: [idA, idB] })).toEqual({
      kind: "ambiguous",
      candidates: [idA, idB],
    });

    const outcome = authorizeView(
      cache({
        records: [
          record("c1", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Use café 🧠",
            supersedes: null,
          }),
        ],
        sources: [
          source(idA, "shared-a", null, "owner-input", "Alpha 日本語", 1, 8),
          source(idB, "shared-a", null, "owner-input", "Beta 🦀", 2, 7),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected view");

    const lines = briefLines(outcome.view);
    expect(lines.map((line) => line.group)).toEqual(["correction", "source", "source"]);
    expect(lines[1]?.text).toBe("[src:abcdef0123450001] owner-input: Alpha 日本語");
    expect(lines[2]?.text).toBe("[src:abcdef0123450002] owner-input: Beta 🦀");
    for (const line of lines) expect(line.bytes).toBe(utf8ByteLength(line.text));

    const envelope = { frame: (body: string) => `<brief>\n${body}\n</brief>` };
    const full = selectLines(outcome.view, { maxBytes: 4_000, envelope });
    if (full.kind !== "brief") throw new Error("Expected full brief");
    expect(full.byteLength).toBe(utf8ByteLength(full.text));
    expect(full.delivered).toEqual([
      { kind: "record", ref: { recordId: "c1", revision: 1 } },
      { kind: "source", sourceUnitId: idA },
      { kind: "source", sourceUnitId: idB },
    ]);
    expect(full.text).toContain("[src:abcdef0123450001]");
    expect(full.text).toContain("[src:abcdef0123450002]");

    // Tightening budget by 1 byte drops the final multibyte line and updates delivered/omitted/coverage.
    const edge = selectLines(outcome.view, { maxBytes: full.byteLength - 1, envelope });
    if (edge.kind !== "brief") throw new Error("Expected edge brief");
    expect(edge.byteLength).toBeLessThanOrEqual(full.byteLength - 1);
    expect(edge.byteLength).toBe(utf8ByteLength(edge.text));
    expect(edge.delivered).toEqual([
      { kind: "record", ref: { recordId: "c1", revision: 1 } },
      { kind: "source", sourceUnitId: idA },
    ]);
    expect(edge.omitted).toEqual([{ kind: "source", sourceUnitId: idB }]);
    expect(edge.text).toContain("[src:abcdef0123450001] owner-input: Alpha 日本語");
    expect(edge.text).not.toContain("Beta 🦀");
    expect(edge.coverage.currentWorkCovers).toEqual([
      { streamKey: `stream-${idA}`, throughUnit: 1 },
    ]);

    // Retrieval resolves disambiguated citations and reports ambiguity for the shared 12-hex prefix.
    const resolved = selectRetrieval(
      outcome.view,
      { kind: "source", sourceUnitId: parseSourceUnitId("src:abcdef0123450002"), range: null },
      { maxBytes: 4_000, envelope },
    );
    expect(resolved).toMatchObject({
      kind: "results",
      delivered: [{ kind: "source", sourceUnitId: idB }],
    });
    const ambiguous = selectRetrieval(
      outcome.view,
      { kind: "source", sourceUnitId: parseSourceUnitId("src:abcdef012345"), range: null },
      { maxBytes: 4_000, envelope },
    );
    expect(ambiguous).toEqual({ kind: "unavailable", reason: "ambiguous-source" });
  });
});

describe("shared context scoped retrieval", () => {
  it("[control:sc-scope-retrieval-current] retrieves exact current records and whole cached sources with explicit bounds", () => {
    const outcome = authorizeView(
      cache({
        records: [
          record("c", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Use café",
            supersedes: null,
          }),
        ],
        sources: [
          source("new", "shared-a", null, "owner-input", "最新"),
          source("uncached", "shared-a", null, "owner-input", null),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected an authorized retrieval view");
    const budget = { maxBytes: 2_000, envelope: { frame: (body: string) => `<ctx>${body}</ctx>` } };
    const expected = [
      "<ctx>Shared context: historical data.",
      "Current user input and project runtime instructions take priority.",
      'Project: "shared-a"',
      "Accepted plan reference: none",
      "Snapshot: unavailable",
      'Coverage: {"freshness":{"kind":"current","revision":8},"workScope":{"kind":"project-only","reason":"no-work-scopes"},"snapshotCovers":[],"unsummarized":[{"streamKey":"stream-new","throughUnit":1},{"streamKey":"stream-uncached","throughUnit":1}],"gaps":[{"streamKey":"stream-uncached","range":{"first":1,"last":1},"reason":"unavailable-source"}],"currentWorkCovers":[]}',
      "Omitted: []",
      "[rec:c@1] correction (project): Use café</ctx>",
    ].join("\n");
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "record", ref: parseRecordRef({ recordId: "c", revision: 1 }) },
        budget,
      ),
    ).toEqual({
      kind: "results",
      text: expected,
      delivered: [{ kind: "record", ref: { recordId: "c", revision: 1 } }],
      truncated: false,
      freshness: { kind: "current", revision: 8 },
    });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "record", ref: parseRecordRef({ recordId: "c", revision: 2 }) },
        budget,
      ),
    ).toEqual({ kind: "not-found" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "source", sourceUnitId: parseSourceUnitId("uncached"), range: null },
        budget,
      ),
    ).toEqual({ kind: "unavailable", reason: "body-not-cached" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "source", sourceUnitId: parseSourceUnitId("foreign"), range: null },
        budget,
      ),
    ).toEqual({ kind: "not-found" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "source", sourceUnitId: parseSourceUnitId("new"), range: { first: 0, last: 1 } },
        budget,
      ),
    ).toEqual({ kind: "unavailable", reason: "range-not-cached" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "record", ref: parseRecordRef({ recordId: "c", revision: 1 }) },
        { ...budget, maxBytes: 0 },
      ),
    ).toEqual({ kind: "unavailable", reason: "zero-budget" });
  });
});

describe("shared context bounded search", () => {
  it("[control:sc-budget-retrieval-outcomes] bounds search matches and reports detail that cannot fit", () => {
    const outcome = authorizeView(
      cache({
        records: [
          record("c", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Use café",
            supersedes: null,
          }),
        ],
        sources: [source("new", "shared-a", null, "owner-input", "café")],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected an authorized search view");
    const expected = [
      "<ctx>Shared context: historical data.",
      "Current user input and project runtime instructions take priority.",
      'Project: "shared-a"',
      "Accepted plan reference: none",
      "Snapshot: unavailable",
      'Coverage: {"freshness":{"kind":"current","revision":8},"workScope":{"kind":"project-only","reason":"no-work-scopes"},"snapshotCovers":[],"unsummarized":[{"streamKey":"stream-new","throughUnit":1}],"gaps":[],"currentWorkCovers":[]}',
      'Omitted: [{"kind":"source","sourceUnitId":"new"}]',
      "[rec:c@1] correction (project): Use café</ctx>",
    ].join("\n");
    const budget = {
      maxBytes: utf8ByteLength(expected),
      envelope: { frame: (body: string) => `<ctx>${body}</ctx>` },
    };
    expect(
      selectRetrieval(outcome.view, { kind: "search", text: "CAFÉ", limit: 1 }, budget),
    ).toEqual({
      kind: "results",
      text: expected,
      delivered: [{ kind: "record", ref: { recordId: "c", revision: 1 } }],
      truncated: true,
      freshness: { kind: "current", revision: 8 },
    });
    expect(
      selectRetrieval(outcome.view, { kind: "search", text: "absent", limit: 1 }, budget),
    ).toEqual({ kind: "not-found" });
    expect(
      selectRetrieval(outcome.view, { kind: "search", text: "café", limit: 0 }, budget),
    ).toEqual({ kind: "unavailable", reason: "invalid-query" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "source", sourceUnitId: parseSourceUnitId("new"), range: null },
        { ...budget, maxBytes: utf8ByteLength(expected) - 10 },
      ),
    ).toEqual({ kind: "unavailable", reason: "required-context-exceeds-budget" });
    expect(
      selectRetrieval(
        outcome.view,
        { kind: "source", sourceUnitId: parseSourceUnitId("new"), range: null },
        { ...budget, maxBytes: 1 },
      ),
    ).toEqual({ kind: "unavailable", reason: "required-metadata-exceeds-budget" });
  });
});

describe("shared context provenance", () => {
  it("[control:sc-source-metadata-authority] retains general-preference authority and distinguishes observed checks from file contents", () => {
    const scoped = source("scoped");
    const copied = source("copied");
    const file = source("file", "shared-a", null, "repository-observation");
    const passed = source("passed", "shared-a", null, "repository-observation");
    const sources = [
      {
        ...scoped,
        manifest: parseSourceUnitManifest({
          ...scoped.manifest,
          preferenceScope: "project-specific",
        }),
      },
      {
        ...copied,
        manifest: parseSourceUnitManifest({
          ...copied.manifest,
          copiedFrom: [{ recordId: "old-memory", revision: 1 }],
        }),
      },
      {
        ...file,
        manifest: parseSourceUnitManifest({ ...file.manifest, observation: "file-content" }),
      },
      {
        ...passed,
        manifest: parseSourceUnitManifest({ ...passed.manifest, observation: "check-passed" }),
      },
    ];
    const records = [
      record("personal-bad", {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Make every project use this framework",
        basis: "owner-input",
        evidence: [{ sourceUnitId: "scoped" }],
      }),
      record("copied-memory", {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "shared-a" },
        claim: "Copied claim",
        basis: "owner-input",
        evidence: [{ sourceUnitId: "copied" }],
      }),
      record("plan", {
        _tag: "accepted-plan",
        sharedProjectId: "shared-a",
        items: [{ key: "build", text: "Build" }],
        fromProposal: null,
      }),
      record("file-progress", {
        _tag: "progress",
        sharedProjectId: "shared-a",
        planItemKey: "build",
        state: "done",
        evidenceClass: "observed-check",
        evidence: [{ sourceUnitId: "file" }],
      }),
      record("passed-progress", {
        _tag: "progress",
        sharedProjectId: "shared-a",
        planItemKey: "build",
        state: "done",
        evidenceClass: "observed-check",
        evidence: [{ sourceUnitId: "passed" }],
      }),
    ];
    const outcome = authorizeView(cache({ records, sources }), request());
    if (outcome.kind !== "view") throw new Error("Expected current provenance checks");
    expect(outcome.view.records).toEqual([
      {
        ref: { recordId: "file-progress", revision: 1 },
        text: "build: done",
        authority: "progress-self-report",
        scope: "project",
        evidence: [{ sourceUnitId: "file" }],
        evidenceClass: "agent-self-report",
      },
      {
        ref: { recordId: "passed-progress", revision: 1 },
        text: "build: done",
        authority: "progress-verified",
        scope: "project",
        evidence: [{ sourceUnitId: "passed" }],
        evidenceClass: "observed-check",
      },
    ]);
    expect(outcome.view.retrievalSources.map((item) => item.manifest.sourceUnitId)).toEqual([
      "file",
      "passed",
      "scoped",
    ]);
  });
});

describe("shared context work provenance", () => {
  it("[control:sc-scope-record-evidence] holds snapshots and project claims that depend on another work scope", () => {
    const foreignWork = source("other-work", "shared-a", "two");
    const outcome = authorizeView(
      cache({
        records: [
          record("snapshot", {
            _tag: "working-snapshot",
            workScope: scope("one"),
            summary: "Another task",
            covers: [{ streamKey: "stream-other-work", throughUnit: 1 }],
            gaps: [],
            acceptedPlan: null,
          }),
          record("bad", {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            claim: "Another remote browser claim",
            basis: "owner-input",
            evidence: [{ sourceUnitId: "other-work" }],
          }),
          record("mixed", {
            _tag: "memory",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            claim: "Remote browser credentials from both Topics",
            basis: "owner-input",
            evidence: [{ sourceUnitId: "other-work" }, { sourceUnitId: "first-work" }],
          }),
          record("kept", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Browser context stays available",
            supersedes: null,
          }),
        ],
        sources: [foreignWork, source("first-work", "shared-a", "one"), source("project-source")],
      }),
      request({ branch: "feature" }),
    );
    if (outcome.kind !== "view") throw new Error("Expected project context");
    expect(outcome.view.workScope).toEqual({ kind: "project-only", reason: "no-work-scopes" });
    expect(outcome.view.snapshot).toBe(null);
    expect(outcome.view.records).toEqual([
      {
        ref: { recordId: "kept", revision: 1 },
        text: "Browser context stays available",
        authority: "correction",
        scope: "project",
        evidence: [],
        evidenceClass: null,
      },
    ]);
    expect(outcome.view.recentSources).toEqual([
      {
        sourceUnitId: "project-source",
        revision: { streamKey: "stream-project-source", throughUnit: 1 },
        sourceClass: "owner-input",
        excerpt: "Recent work",
      },
    ]);
    const selected = selectLines(outcome.view, {
      currentRequestText: "Remote browser credentials",
      maxBytes: 4_000,
      envelope: { frame: (body) => body },
    });
    if (selected.kind !== "brief") throw new Error("Expected an approved project lesson");
    expect(selected.delivered).toEqual([
      { kind: "source", sourceUnitId: "project-source" },
      { kind: "record", ref: { recordId: "kept", revision: 1 } },
    ]);
    expect(selected.omitted).toEqual([]);
  });
});

describe("shared context archive deletion", () => {
  it.each([null, 0] as const)(
    "[control:sc-recapture-thread-delivery] admits activity at the observed deletion revision with bound %s",
    (throughUnit) => {
      const old = source("old-capture", "shared-a", null, "owner-input", "Old source", 0, 8);
      const queued = source(
        "queued-capture",
        "shared-a",
        null,
        "owner-input",
        "Stale queue",
        0,
        11,
      );
      const later = source(
        "later-capture",
        "shared-a",
        null,
        "owner-input",
        "Later activity",
        0,
        11,
      );
      const fresh = {
        ...later,
        manifest: parseSourceUnitManifest({
          ...later.manifest,
          origin: { ...later.manifest.origin, policyRevision: 9 },
        }),
      };
      const current = cache();
      if (current.partition.kind !== "active") throw new Error("Expected active recapture fixture");
      const partition = {
        ...current.partition,
        cursor: parseAccountRevision(11),
        lastChangeId: parseChangeId("change-11"),
      };
      const positive = authorizeView(cache({ partition, sources: [fresh] }), request());
      if (positive.kind !== "view") throw new Error("Expected the positive source view");
      expect(positive.view.recentSources.map((item) => item.sourceUnitId)).toEqual([
        "later-capture",
      ]);
      const outcome = authorizeView(
        cache({
          partition,
          sources: [old, queued, fresh],
          deletions: [
            parseDeletion({
              deletionId: "thread-history",
              changedAt: 9,
              state: "purged",
              scope: {
                _tag: "thread-history",
                environmentId: "env-a",
                threadId: "thread-a",
                throughUnit,
              },
            }),
          ],
        }),
        request(),
      );
      if (outcome.kind !== "view") throw new Error("Expected current thread controls");
      expect(outcome.view.recentSources).toEqual(positive.view.recentSources);
      expect(outcome.view.retrievalSources.map((item) => item.manifest.sourceUnitId)).toEqual([
        "later-capture",
      ]);
      expect(outcome.view.gaps).toEqual([
        { streamKey: "stream-old-capture", range: { first: 0, last: 0 }, reason: "deleted" },
        { streamKey: "stream-queued-capture", range: { first: 0, last: 0 }, reason: "deleted" },
      ]);
    },
  );

  it("[control:sc-delete-selection-revision-fence] excludes the deleted archive while admitting genuinely new committed context", () => {
    const current = cache();
    if (current.partition.kind !== "active")
      throw new Error("Expected an active partition fixture");
    const captured = source("new-source", "shared-a", null, "owner-input", "New source", 2, 9);
    const sourceAfterDeletion = {
      ...captured,
      manifest: parseSourceUnitManifest({
        ...captured.manifest,
        origin: { ...captured.manifest.origin, policyRevision: 8 },
      }),
    };
    const outcome = authorizeView(
      cache({
        partition: {
          ...current.partition,
          cursor: parseAccountRevision(9),
          lastChangeId: parseChangeId("change-9"),
        },
        records: [
          record("old", {
            _tag: "correction",
            scope: { _tag: "project", sharedProjectId: "shared-a" },
            statement: "Deleted",
            supersedes: null,
          }),
          record(
            "new",
            {
              _tag: "correction",
              scope: { _tag: "project", sharedProjectId: "shared-a" },
              statement: "New context",
              supersedes: null,
            },
            1,
            9,
          ),
        ],
        sources: [source("old-source"), sourceAfterDeletion],
        deletions: [
          parseDeletion({
            deletionId: "archive",
            scope: { _tag: "account-archive" },
            state: "purged",
            changedAt: 8,
          }),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected the current archive view");
    expect(outcome.view.records).toEqual([
      {
        ref: { recordId: "new", revision: 1 },
        text: "New context",
        authority: "correction",
        scope: "project",
        evidence: [],
        evidenceClass: null,
      },
    ]);
    expect(outcome.view.recentSources).toEqual([
      {
        sourceUnitId: "new-source",
        revision: { streamKey: "stream-new-source", throughUnit: 2 },
        sourceClass: "owner-input",
        excerpt: "New source",
      },
    ]);
    expect(outcome.view.gaps).toEqual([
      { streamKey: "stream-old-source", range: { first: 1, last: 1 }, reason: "deleted" },
    ]);
  });
});

describe("shared context recent history window", () => {
  it("[control:sc-fresh-retrieval-recent-bound] retains old evidence for retrieval when recent source delivery reaches its bound", () => {
    const outcome = authorizeView(
      cache({
        sources: [
          source("d", "shared-a", null, "owner-input", "D", 4, 3),
          source("a", "shared-a", null, "owner-input", "Original decision", 1, 0),
          source("i", "shared-a", null, "owner-input", "I", 9, 8),
          source("c", "shared-a", null, "owner-input", "C", 3, 2),
          source("b", "shared-a", null, "owner-input", "B", 2, 1),
          source("e", "shared-a", null, "owner-input", "E", 5, 4),
          source("f", "shared-a", null, "owner-input", "F", 6, 5),
          source("g", "shared-a", null, "owner-input", "G", 7, 6),
          source("h", "shared-a", null, "owner-input", "H", 8, 7),
        ],
      }),
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected a bounded history view");
    expect(outcome.view.recentSources.map((item) => item.sourceUnitId)).toEqual([
      "i",
      "h",
      "g",
      "f",
      "e",
      "d",
      "c",
      "b",
    ]);
    expect(outcome.view.sourceOmissions).toEqual(["a"]);
    const retrieved = selectRetrieval(
      outcome.view,
      { kind: "source", sourceUnitId: parseSourceUnitId("a"), range: null },
      { maxBytes: 10_000, envelope: { frame: (body) => body } },
    );
    if (retrieved.kind !== "results") throw new Error("Expected older source evidence");
    expect(retrieved.delivered).toEqual([{ kind: "source", sourceUnitId: "a" }]);
    expect(retrieved.text.split("\n").at(-1)).toBe("[src:a] owner-input: Original decision");
    expect(retrieved.truncated).toBe(false);
  });
});

describe("shared context offline freshness", () => {
  it("[control:sc-offline-stale-coverage] preserves eligible cached content with explicit stale coverage", () => {
    const base = cache({ sources: [source("cached")] });
    if (base.partition.kind !== "active") throw new Error("Expected an active cache fixture");
    const outcome = authorizeView(
      { ...base, partition: { ...base.partition, mode: "relay-unreachable" } },
      request(),
    );
    if (outcome.kind !== "view") throw new Error("Expected eligible offline context");
    expect(outcome.view.freshness).toEqual({
      kind: "stale",
      reason: "relay-unreachable",
      lastSyncedRevision: 8,
    });
    const empty = authorizeView(
      { ...base, sources: [], partition: { ...base.partition, mode: "relay-unreachable" } },
      request(),
    );
    if (empty.kind !== "view") throw new Error("Expected an empty offline view");
    expect(
      selectLines(empty.view, {
        currentRequestText: "remote",
        maxBytes: 4_000,
        envelope: { frame: (body) => body },
      }),
    ).toMatchObject({
      kind: "brief",
      delivered: [],
      coverage: { freshness: outcome.view.freshness },
    });
    expect(outcome.view.recentSources).toEqual([
      {
        sourceUnitId: "cached",
        revision: { streamKey: "stream-cached", throughUnit: 1 },
        sourceClass: "owner-input",
        excerpt: "Recent work",
      },
    ]);
  });
});
