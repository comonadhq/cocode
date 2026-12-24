import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  AccountOverview,
  ControlRequest,
  ImportGrant,
  ImportGrantId,
  RecordId,
  SharedRecord,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import { buildPage } from "../sharedContextPage.ts";
import type { SharedContextAccountData } from "../sharedContextState.ts";
import type { DestinationCandidate, PageContext, PageLists, SectionKey } from "./model.ts";
import {
  createMemoizedSectionCache,
  createPageCache,
  destinationLookup,
  threadIndex,
  threadIndexEqual,
  type ThreadIndexInput,
} from "./pageCache.ts";

const decodeOverview = Schema.decodeSync(AccountOverview);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeRequest = Schema.decodeSync(ControlRequest);
const decodeGrant = Schema.decodeSync(ImportGrant);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projectA = ProjectId.make("checkout-a");
const projectB = ProjectId.make("checkout-b");
const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const threadC = ThreadId.make("thread-c");
const threadD = ThreadId.make("thread-d");
const taskA = ScheduledTaskId.make("task-a");

const utc = (iso: string) => DateTime.makeUnsafe(iso);

type FakeThreadShell = ThreadIndexInput & {
  readonly updatedAt: string;
  readonly unreadCount: number;
  readonly messageCount: number;
  readonly streaming: boolean;
};

const makeThread = (
  id: ThreadId,
  title: string,
  patch: Partial<FakeThreadShell> = {},
): FakeThreadShell => ({
  environmentId: envA,
  id,
  title,
  projectId: projectA,
  guestShare: false,
  guestShareExpiresAt: null,
  updatedAt: "2026-11-14T10:00:00.000Z",
  unreadCount: 0,
  messageCount: 3,
  streaming: false,
  ...patch,
});

const memoryRecord = (recordId: string, claim: string) =>
  decodeRecord({
    recordId,
    revision: 1,
    changedAt: 5,
    author: { _tag: "user", accountId: "account-a" },
    body: {
      _tag: "memory",
      scope: { _tag: "personal" },
      claim,
      basis: "owner-input",
      evidence: [],
    },
  });

const reviewRecord = (recordId: string, candidate: string) =>
  decodeRecord({
    recordId,
    revision: 1,
    changedAt: 6,
    author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
    body: {
      _tag: "review-item",
      reason: "uncertain-conflict",
      scope: { _tag: "personal" },
      candidate,
      sources: [],
      contests: null,
    },
  });

const statusFor = (
  localProjects: typeof SharedContextStatusResult.Encoded.localProjects = [],
  lastSyncedRevision = 42,
) =>
  decodeStatus({
    projectId: "checkout-a",
    localProjects,
    distillOffers: [],
    availability: {
      kind: "active",
      accountId: "account-a",
      mode: "current",
      lastSyncedRevision,
    },
    link: { kind: "unlinked" },
    uploads: { pending: 0, rejected: 0, held: [] },
  });

const baseOverviewEncoded = {
  accountId: "account-a",
  revision: 42,
  readAt: "2026-11-14T10:30:00.000Z",
  controls: {
    capturePaused: false,
    captureChangedAt: 1,
    routine: {
      enabled: true,
      schedule: { localTime: "03:00", timeZone: "Europe/London" },
      profile: null,
      changedAt: 1,
    },
    exposures: [
      {
        target: { _tag: "thread", environmentId: "env-a", threadId: "thread-a" },
        enabled: true,
        changedAt: 2,
      },
      {
        target: { _tag: "scheduled-task", environmentId: "env-a", scheduledTaskId: "task-a" },
        enabled: true,
        changedAt: 2,
      },
    ],
    providerRoots: [
      {
        rootId: "root-1",
        environmentId: "env-a",
        kind: "claude",
        canonicalPath: "/Users/alex/.claude",
        originLabel: "Claude home",
        layout: "home",
        state: "active",
      },
    ],
    workScopeSelections: [
      {
        environmentId: "env-a",
        localProjectId: "checkout-a",
        sharedProjectId: "project-a",
        linkGeneration: 1,
        workScopeId: "scope-1",
        changedAt: 3,
      },
    ],
  },
  sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
  links: [
    {
      environmentId: "env-a",
      localProjectId: "checkout-a",
      sharedProjectId: "project-a",
      generation: 1,
      state: "active",
      captureEnabled: true,
      captureChangedAt: 1,
    },
  ],
  environments: [
    {
      environmentId: "env-a",
      state: "bound",
      lastSyncedRevision: 42,
      sync: { revision: 42, receivedAt: "2026-11-14T10:26:00.000Z" },
    },
  ],
  runs: [
    {
      runId: "run-1",
      purpose: "day-dream",
      dueKey: "Europe/London:2026-11-14",
      state: { _tag: "published", publishedAt: 40 },
      inputCount: 4,
      joinedRequests: 0,
    },
  ],
  deletions: [
    {
      deletionId: "del-1",
      scope: {
        _tag: "thread-history",
        environmentId: "env-a",
        threadId: "thread-c",
        throughUnit: null,
      },
      state: "purged",
      changedAt: 10,
    },
  ],
  suppressions: [
    {
      suppressionId: "sup-1",
      record: { recordId: "mem-1", revision: 1 },
      units: [],
      claimFingerprint: "a".repeat(64),
      state: "active",
      changedAt: 12,
    },
  ],
  pendingRequests: [
    decodeRequest({
      requestId: "req-1",
      proposer: { _tag: "thread-agent", threadId: "thread-b", driver: "claudeAgent" },
      environmentId: "env-a",
      command: { _tag: "request-run-now", purpose: "day-dream" },
      state: "pending",
      changedAt: 15,
    }),
  ],
  reviewItems: 1,
  planProposals: 0,
  usage: { storedBytes: 1_048_576, limitBytes: 26_214_400, state: "ok" },
} satisfies typeof AccountOverview.Encoded;

const makeData = (
  patch: Partial<SharedContextAccountData> = {},
  overviewPatch: Partial<typeof AccountOverview.Encoded> = {},
): SharedContextAccountData => ({
  overview: decodeOverview({ ...baseOverviewEncoded, ...overviewPatch }),
  records: [memoryRecord("mem-1", "Prefer Effect.fn"), reviewRecord("rev-1", "Use Bun")],
  nextRecords: null,
  contestedRecords: { kind: "loaded", records: [] },
  importGrants: [
    decodeGrant({
      importGrantId: "grant-1",
      environmentId: "env-a",
      bindingId: "bind-1",
      previewId: "preview-1",
      rootId: "root-1",
      sharedProjectId: "project-a",
      selections: [],
      generation: 1,
      state: "uploaded",
      grantedBy: "account-a",
    }),
  ],
  nextImportGrants: null,
  ...patch,
});

const makeEnvironments = (): ReadonlyArray<EnvironmentAccess> => [
  {
    environmentId: envA,
    name: "MacBook Pro",
    connected: true,
    canWriteSettings: true,
    canReadFiles: true,
  },
];

const makeScheduledTasks = (): ReadonlyArray<DestinationCandidate> => [
  {
    target: { _tag: "scheduled-task", environmentId: envA, scheduledTaskId: taskA },
    title: "Nightly check",
    localProjectId: projectA,
  },
];

const makeThreads = (): ReadonlyArray<FakeThreadShell> => [
  makeThread(threadA, "Exposed thread"),
  makeThread(threadB, "Proposer thread"),
  makeThread(threadC, "Deleted thread"),
  makeThread(threadD, "Unrelated thread"),
];

const makeContext = (
  threads: ReadonlyArray<FakeThreadShell> = makeThreads(),
  patch: Partial<PageContext> = {},
): PageContext => {
  const index = threadIndex(threads);
  return {
    environments: makeEnvironments(),
    projects: [{ environmentId: envA, localProjectId: projectA, name: "cocode", path: "/repo" }],
    destination: destinationLookup(index, makeScheduledTasks()),
    checks: new Map(),
    checkTimes: {
      overviewLoadedAt: utc("2026-11-14T10:30:00.000Z"),
      checkedAt: new Map(),
    },
    failed: new Map(),
    formatTime: DateTime.formatIso,
    ...patch,
  };
};

const makeLists = (patch: Partial<PageLists> = {}): PageLists => ({
  recordsAfter: null,
  importsAfter: null,
  lists: {
    records: { kind: "loaded" },
    imports: { kind: "loaded" },
  },
  ...patch,
});

const ALL_SECTIONS: ReadonlyArray<SectionKey> = [
  "summary",
  "attention",
  "records",
  "projects",
  "destinations",
  "imports",
  "dayDream",
  "environments",
  "history",
];

describe("threadIndex", () => {
  it("ignores unrelated workspace and streaming fields so ticks produce an equal ThreadIndex", () => {
    const initial = [
      makeThread(threadA, "Fix relay", {
        guestShare: true,
        guestShareExpiresAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-11-14T10:00:00.000Z",
        unreadCount: 0,
        messageCount: 3,
        streaming: false,
      }),
      makeThread(threadB, "Review PR", {
        environmentId: envB,
        projectId: projectB,
      }),
    ];
    const afterTick = [
      makeThread(threadB, "Review PR", {
        environmentId: envB,
        projectId: projectB,
        updatedAt: "2026-11-14T10:05:00.000Z",
        unreadCount: 4,
        messageCount: 99,
        streaming: true,
      }),
      makeThread(threadA, "Fix relay", {
        guestShare: true,
        guestShareExpiresAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-11-14T10:06:00.000Z",
        unreadCount: 2,
        messageCount: 15,
        streaming: true,
      }),
    ];

    const first = threadIndex(initial);
    const second = threadIndex(afterTick);
    const reused = threadIndex(afterTick, first);

    expect(first.size).toBe(2);
    expect(threadIndexEqual(first, second)).toBe(true);
    expect(Equal.equals(first, second)).toBe(true);
    expect(first).toEqual(second);
    expect(reused).toBe(first);

    expect(first.get(envA, threadA)).toEqual({
      environmentId: envA,
      id: threadA,
      title: "Fix relay",
      projectId: projectA,
      guestShare: true,
      guestShareExpiresAt: "2026-12-01T00:00:00.000Z",
    });
    expect(first.get(envB, threadA)).toBeNull();
  });

  it("detects changes to title, projectId, guestShare, guestShareExpiresAt, and membership", () => {
    const base = threadIndex([
      makeThread(threadA, "Initial", {
        guestShare: false,
        guestShareExpiresAt: null,
      }),
    ]);

    const changedTitle = threadIndex([makeThread(threadA, "Renamed")], base);
    const changedProject = threadIndex([makeThread(threadA, "Initial", { projectId: projectB })]);
    const changedGuest = threadIndex([makeThread(threadA, "Initial", { guestShare: true })]);
    const changedExpiry = threadIndex([
      makeThread(threadA, "Initial", { guestShareExpiresAt: "2026-12-01T00:00:00.000Z" }),
    ]);
    const added = threadIndex([makeThread(threadA, "Initial"), makeThread(threadB, "Extra")]);

    for (const candidate of [changedTitle, changedProject, changedGuest, changedExpiry, added]) {
      expect(threadIndexEqual(base, candidate)).toBe(false);
      expect(Equal.equals(base, candidate)).toBe(false);
      expect(candidate).not.toBe(base);
    }
  });

  it("resolves thread and scheduled-task destinations in O(1)", () => {
    const index = threadIndex([makeThread(threadA, "Exposed thread")]);
    const lookup = destinationLookup(index, makeScheduledTasks());

    expect(lookup({ _tag: "thread", environmentId: envA, threadId: threadA })).toEqual({
      target: { _tag: "thread", environmentId: envA, threadId: threadA },
      title: "Exposed thread",
      localProjectId: projectA,
    });
    expect(lookup({ _tag: "thread", environmentId: envB, threadId: threadA })).toBeNull();
    expect(lookup({ _tag: "scheduled-task", environmentId: envA, scheduledTaskId: taskA })).toEqual(
      {
        target: { _tag: "scheduled-task", environmentId: envA, scheduledTaskId: taskA },
        title: "Nightly check",
        localProjectId: projectA,
      },
    );
  });
});

describe("createMemoizedSectionCache", () => {
  it("rebuilds only the section whose narrowed dependencies changed and supports clearing", () => {
    const cache = createMemoizedSectionCache<{
      readonly summary: { readonly label: string };
      readonly records: { readonly count: number };
    }>();
    const buildSummary = vi.fn((label: string) => ({ label }));
    const buildRecords = vi.fn((count: number) => ({ count }));

    const s1 = cache.get("summary", ["ok"], () => buildSummary("ok"));
    const r1 = cache.get("records", [1], () => buildRecords(1));

    const s2 = cache.get("summary", ["ok"], () => buildSummary("ok"));
    const r2 = cache.get("records", [2], () => buildRecords(2));

    expect(s2).toBe(s1);
    expect(r2).not.toBe(r1);
    expect(buildSummary).toHaveBeenCalledTimes(1);
    expect(buildRecords).toHaveBeenCalledTimes(2);

    // Clearing one section leaves the other warm.
    cache.clear("summary");
    const s3 = cache.get("summary", ["ok"], () => buildSummary("ok"));
    const r3 = cache.get("records", [2], () => buildRecords(2));
    expect(s3).not.toBe(s1);
    expect(r3).toBe(r2);

    // Custom depsEqual preserves identity across equivalent fresh arrays.
    const arrCache = createMemoizedSectionCache<{ readonly items: ReadonlyArray<string> }>();
    const buildItems = vi.fn((items: ReadonlyArray<string>) => [...items]);
    const i1 = arrCache.get(
      "items",
      [["a", "b"]],
      () => buildItems(["a", "b"]),
      ([left], [right]) => left.length === right.length && left.every((v, idx) => v === right[idx]),
    );
    const i2 = arrCache.get(
      "items",
      [["a", "b"]],
      () => buildItems(["a", "b"]),
      ([left], [right]) => left.length === right.length && left.every((v, idx) => v === right[idx]),
    );
    expect(i2).toBe(i1);
    expect(buildItems).toHaveBeenCalledTimes(1);
  });
});

const serializablePage = (page: ReturnType<typeof buildPage>) =>
  JSON.parse(JSON.stringify(page)) as unknown;

describe("createPageCache", () => {
  it("produces a Page structurally identical to SharedContextPage.buildPage", () => {
    const data = makeData();
    const context = makeContext();
    const lists = makeLists();
    const cache = createPageCache();

    const cached = cache.build({ data, context, filter: "all", lists });
    const direct = buildPage(data, context, "all", lists);

    expect(serializablePage(cached)).toEqual(serializablePage(direct));
    expect(
      cached.summary.changeLimit.kind === "form" &&
        cached.summary.changeLimit.form.command({ limit: "50" }),
    ).toEqual(
      direct.summary.changeLimit.kind === "form" &&
        direct.summary.changeLimit.form.command({ limit: "50" }),
    );
  });

  it("returns exact === Page and section references on unrelated workspace and thread ticks", () => {
    const data = makeData();
    const cache = createPageCache();

    const first = cache.build({
      data,
      context: makeContext(makeThreads()),
      filter: "all",
      lists: makeLists(),
    });

    // Simulate a noisy workspace tick: brand-new arrays, closures, maps, DateTime wrapper,
    // streaming thread ticks, and even a title edit on an unreferenced thread.
    const tickedThreads: ReadonlyArray<FakeThreadShell> = [
      makeThread(threadA, "Exposed thread", {
        updatedAt: "2026-11-14T10:35:00.000Z",
        unreadCount: 5,
        messageCount: 44,
        streaming: true,
      }),
      makeThread(threadB, "Proposer thread", {
        updatedAt: "2026-11-14T10:35:00.000Z",
        streaming: true,
      }),
      makeThread(threadC, "Deleted thread", {
        unreadCount: 1,
      }),
      makeThread(threadD, "Renamed unreferenced thread", {
        streaming: true,
      }),
    ];

    const second = cache.build({
      data: {
        ...data,
        contestedRecords: {
          kind: "loaded",
          records: data.contestedRecords.kind === "loaded" ? data.contestedRecords.records : [],
        },
      },
      context: makeContext(tickedThreads),
      filter: "all",
      lists: makeLists(),
    });

    expect(second).toBe(first);
    for (const section of ALL_SECTIONS) {
      expect(second[section]).toBe(first[section]);
    }
  });

  it("rebuilds only records when filter, records list, or records paging changes", () => {
    const data = makeData();
    const context = makeContext();
    const lists = makeLists();
    const cache = createPageCache();

    const first = cache.build({ data, context, filter: "all", lists });
    const afterFilter = cache.build({ data, context: makeContext(), filter: "review", lists });

    expect(afterFilter.records).not.toBe(first.records);
    expect(afterFilter.records.filter).toBe("review");
    for (const section of ALL_SECTIONS) {
      if (section !== "records") expect(afterFilter[section]).toBe(first[section]);
    }

    const afterCursor = cache.build({
      data,
      context: makeContext(),
      filter: "review",
      lists: makeLists({ recordsAfter: RecordId.make("rev-0") }),
    });
    expect(afterCursor.records).not.toBe(afterFilter.records);
    for (const section of ALL_SECTIONS) {
      if (section !== "records") expect(afterCursor[section]).toBe(afterFilter[section]);
    }
  });

  it("rebuilds only imports when importGrants or imports paging changes", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    const second = cache.build({
      data: { ...data, importGrants: [] },
      context: makeContext(),
      filter: "all",
      lists: makeLists({ importsAfter: ImportGrantId.make("grant-0") }),
    });

    expect(second.imports).not.toBe(first.imports);
    for (const section of ALL_SECTIONS) {
      if (section !== "imports") expect(second[section]).toBe(first[section]);
    }
  });

  it("rebuilds only the section referencing a renamed thread", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(makeThreads()),
      filter: "all",
      lists: makeLists(),
    });

    // Rename threadA (only in exposures -> destinations).
    const exposedRenamed = cache.build({
      data,
      context: makeContext([
        makeThread(threadA, "Exposed thread v2"),
        makeThread(threadB, "Proposer thread"),
        makeThread(threadC, "Deleted thread"),
      ]),
      filter: "all",
      lists: makeLists(),
    });
    expect(exposedRenamed.destinations).not.toBe(first.destinations);
    expect(exposedRenamed.destinations.rows[0]?.label).toBe("Exposed thread v2");
    for (const section of ALL_SECTIONS) {
      if (section !== "destinations") expect(exposedRenamed[section]).toBe(first[section]);
    }

    // Rename threadB (only in pendingRequests -> attention).
    const proposerRenamed = cache.build({
      data,
      context: makeContext([
        makeThread(threadA, "Exposed thread v2"),
        makeThread(threadB, "Proposer thread v2"),
        makeThread(threadC, "Deleted thread"),
      ]),
      filter: "all",
      lists: makeLists(),
    });
    expect(proposerRenamed.attention).not.toBe(exposedRenamed.attention);
    expect(proposerRenamed.attention.requests[0]?.proposer).toContain("Proposer thread v2");
    for (const section of ALL_SECTIONS) {
      if (section !== "attention") expect(proposerRenamed[section]).toBe(exposedRenamed[section]);
    }

    // Rename threadC (only in deletions -> history).
    const deletedRenamed = cache.build({
      data,
      context: makeContext([
        makeThread(threadA, "Exposed thread v2"),
        makeThread(threadB, "Proposer thread v2"),
        makeThread(threadC, "Deleted thread v2"),
      ]),
      filter: "all",
      lists: makeLists(),
    });
    expect(deletedRenamed.history).not.toBe(proposerRenamed.history);
    expect(deletedRenamed.history.deletions[0]?.scope).toContain("Deleted thread v2");
    for (const section of ALL_SECTIONS) {
      if (section !== "history") expect(deletedRenamed[section]).toBe(proposerRenamed[section]);
    }
  });

  it("rebuilds only summary on usage changes and only environments + dayDream on check updates", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    const dataWithNewUsage: SharedContextAccountData = {
      ...data,
      overview: {
        ...data.overview,
        usage: { ...data.overview.usage, storedBytes: 2_097_152 },
      },
    };
    const usageChanged = cache.build({
      data: dataWithNewUsage,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(usageChanged.summary).not.toBe(first.summary);
    for (const section of ALL_SECTIONS) {
      if (section !== "summary") expect(usageChanged[section]).toBe(first[section]);
    }

    // A check that does not change localProjects rebuilds environments and dayDream only.
    const checkedContext = makeContext(makeThreads(), {
      checks: new Map([[envA, statusFor()]]),
      checkTimes: {
        overviewLoadedAt: utc("2026-11-14T10:30:00.000Z"),
        checkedAt: new Map([[envA, utc("2026-11-14T10:31:00.000Z")]]),
      },
    });
    const afterCheck = cache.build({
      data: dataWithNewUsage,
      context: checkedContext,
      filter: "all",
      lists: makeLists(),
    });
    expect(afterCheck.environments).not.toBe(usageChanged.environments);
    expect(afterCheck.dayDream).not.toBe(usageChanged.dayDream);
    for (const section of ALL_SECTIONS) {
      if (section !== "environments" && section !== "dayDream") {
        expect(afterCheck[section]).toBe(usageChanged[section]);
      }
    }

    // A check that discovers a new localProject also rebuilds projects cleanly.
    const discoveredContext = makeContext(makeThreads(), {
      checks: new Map([[envA, statusFor([{ localProjectId: "checkout-b", name: "new-repo" }])]]),
      checkTimes: {
        overviewLoadedAt: utc("2026-11-14T10:30:00.000Z"),
        checkedAt: new Map([[envA, utc("2026-11-14T10:32:00.000Z")]]),
      },
    });
    const afterDiscovery = cache.build({
      data: dataWithNewUsage,
      context: discoveredContext,
      filter: "all",
      lists: makeLists(),
    });
    expect(afterDiscovery.projects).not.toBe(afterCheck.projects);
    expect(afterDiscovery.records).toBe(afterCheck.records);
    expect(afterDiscovery.imports).toBe(afterCheck.imports);
    expect(afterDiscovery.destinations).toBe(afterCheck.destinations);
    expect(afterDiscovery.history).toBe(afterCheck.history);
  });

  it("rebuilds history when a forgotten memory claim changes and projects when a working-snapshot task label appears", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    // Update the forgotten memory's claim -> rebuilds records and history only.
    const updatedClaim = cache.build({
      data: {
        ...data,
        records: [
          memoryRecord("mem-1", "Updated forgotten claim"),
          reviewRecord("rev-1", "Use Bun"),
        ],
      },
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(updatedClaim.records).not.toBe(first.records);
    expect(updatedClaim.history).not.toBe(first.history);
    expect(updatedClaim.history.suppressions[0]?.title).toBe("Updated forgotten claim");
    for (const section of ALL_SECTIONS) {
      if (section !== "records" && section !== "history") {
        expect(updatedClaim[section]).toBe(first[section]);
      }
    }

    // Add a working-snapshot resolving scope-1's task label -> rebuilds records and projects.
    const snapshot = decodeRecord({
      recordId: "snap-1",
      revision: 1,
      changedAt: 20,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "working-snapshot",
        workScope: {
          workScopeId: WorkScopeId.make("scope-1"),
          sharedProjectId: "project-a",
          environmentId: "env-a",
          threadId: "thread-a",
          branch: "feat/cache",
          label: "Cache overhaul",
        },
        summary: "Snapshot summary",
        covers: [],
        gaps: [],
        acceptedPlan: null,
      },
    });
    const withSnapshot = cache.build({
      data: {
        ...data,
        records: [
          memoryRecord("mem-1", "Updated forgotten claim"),
          reviewRecord("rev-1", "Use Bun"),
          snapshot,
        ],
      },
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(withSnapshot.projects).not.toBe(updatedClaim.projects);
    expect(withSnapshot.projects.rows[0]?.links[0]).toMatchObject({
      state: "active",
      workScope: { label: "Topic: Cache overhaul" },
    });
    expect(withSnapshot.destinations).toBe(updatedClaim.destinations);
    expect(withSnapshot.imports).toBe(updatedClaim.imports);
    expect(withSnapshot.dayDream).toBe(updatedClaim.dayDream);
    expect(withSnapshot.environments).toBe(updatedClaim.environments);
  });

  it("rebuilds only environments and dayDream when formatTime changes, and clears all sections on clear()", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    const shortFormat = (at: DateTime.Utc) => DateTime.formatIso(at).slice(11, 16);
    const formatted = cache.build({
      data,
      context: makeContext(makeThreads(), { formatTime: shortFormat }),
      filter: "all",
      lists: makeLists(),
    });

    expect(formatted.environments).not.toBe(first.environments);
    expect(formatted.dayDream).not.toBe(first.dayDream);
    for (const section of ALL_SECTIONS) {
      if (section !== "environments" && section !== "dayDream") {
        expect(formatted[section]).toBe(first[section]);
      }
    }

    cache.clear();
    const rebuilt = cache.build({
      data,
      context: makeContext(makeThreads(), { formatTime: shortFormat }),
      filter: "all",
      lists: makeLists(),
    });
    expect(rebuilt).not.toBe(formatted);
    for (const section of ALL_SECTIONS) {
      expect(rebuilt[section]).not.toBe(formatted[section]);
    }
    expect(serializablePage(rebuilt)).toEqual(serializablePage(formatted));
  });

  it("rebuilds only attention and records when reviewItems changes", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.build({
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    const reviewUpdated = cache.build({
      data: {
        ...data,
        overview: {
          ...data.overview,
          reviewItems: data.overview.reviewItems + 2,
        },
      },
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });

    expect(reviewUpdated.attention).not.toBe(first.attention);
    expect(reviewUpdated.records).not.toBe(first.records);
    for (const section of ALL_SECTIONS) {
      if (section !== "attention" && section !== "records") {
        expect(reviewUpdated[section]).toBe(first[section]);
      }
    }
  });

  it("memoizes buildView across unchanged inputs and updates only when active view or data changes", () => {
    const data = makeData();
    const cache = createPageCache();
    const first = cache.buildView({
      view: "overview",
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    const second = cache.buildView({
      view: "overview",
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(second).toBe(first);

    const switched = cache.buildView({
      view: "devices",
      data,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(switched.body.view).toBe("devices");
    expect(switched.tabs).toBe(first.tabs);

    // Updating excludedThreads or clearing threadCaptureExclusion rebuilds history and drops unsupported actions without rebuilding unrelated sections.
    const excludedData = makeData(
      {},
      {
        capabilities: { threadCaptureExclusion: true },
        excludedThreads: [{ environmentId: "env-a", threadId: "thread-a", excludedAt: 42 }],
      },
    );
    const withExcluded = cache.build({
      data: excludedData,
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(withExcluded.history.excludedThreads).toHaveLength(1);
    expect(withExcluded.history.excludedThreads[0]?.enable).not.toBeNull();

    const downgraded = cache.build({
      data: {
        ...excludedData,
        overview: {
          ...excludedData.overview,
          capabilities: { ...excludedData.overview.capabilities, threadCaptureExclusion: false },
        },
      },
      context: makeContext(),
      filter: "all",
      lists: makeLists(),
    });
    expect(downgraded.history).not.toBe(withExcluded.history);
    expect(downgraded.history.excludedThreads[0]?.enable).toBeNull();
    for (const section of ALL_SECTIONS) {
      if (section !== "history") {
        expect(downgraded[section]).toBe(withExcluded[section]);
      }
    }
  });
});
