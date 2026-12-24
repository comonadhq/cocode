import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  ControlRequest,
  DeletionScope,
  DirectAccountControlCommand,
  ImportGrantId,
  ImportPreviewId,
  RecordRef,
  SharedProject,
  SharedRecord,
  UserControlCommand,
  AccountId,
  type AccountQuery,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import type { AtomCommandResult } from "../state/runtime.ts";
import { managedRelaySessionAtom, setManagedRelaySession } from "./managedRelayState.ts";
import {
  clearHeldData,
  createFlow,
  environmentAccess,
  folderPicker,
  isChecking,
  type CheckTarget,
  type EnvironmentAccess,
  type FlowPorts,
  type Intent,
} from "./sharedContextFlow.ts";
import { memoryForm } from "./sharedContextPage/records.ts";
import { buildPage, type PageLists } from "./sharedContextPage.ts";
import { capacityForm } from "./sharedContextPanel.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeReceipt = Schema.decodeUnknownSync(ControlReceipt);
const decodeCommand = Schema.decodeSync(UserControlCommand);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeDirectCommand = Schema.decodeSync(DirectAccountControlCommand);
const decodeRequest = Schema.decodeSync(ControlRequest);
const decodeAccountOverview = Schema.decodeSync(AccountOverview);
const encodeAccountOverview = Schema.encodeSync(AccountOverview);
const project = Schema.decodeSync(SharedProject)({
  sharedProjectId: "project-a",
  name: "CoCode",
  changedAt: 1,
});
const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const envC = EnvironmentId.make("env-c");
const envD = EnvironmentId.make("env-d");
const envE = EnvironmentId.make("env-e");
const projectA = ProjectId.make("project-a");
const projectE = ProjectId.make("project-e");

const data: SharedContextAccountData = {
  overview: Schema.decodeSync(AccountOverview)({
    accountId: "account-a",
    revision: 1,
    controls: {
      capturePaused: false,
      captureChangedAt: 1,
      routine: {
        enabled: false,
        schedule: { localTime: "02:00", timeZone: "Europe/London" },
        profile: null,
        changedAt: 1,
      },
      exposures: [],
      providerRoots: [],
    },
    sharedProjects: [],
    links: [],
    environments: [],
    runs: [],
    deletions: [],
    suppressions: [],
    pendingRequests: [],
    reviewItems: 0,
    usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
  }),
  records: [],
  importGrants: [],
  nextRecords: null,
  contestedRecords: { kind: "loaded", records: [] },
  nextImportGrants: null,
};
const firstPages: PageLists = {
  recordsAfter: null,
  importsAfter: null,
  lists: { records: { kind: "loaded" }, imports: { kind: "loaded" } },
};
const record = Schema.decodeSync(RecordRef)({ recordId: "record-a", revision: 1 });
const recordScope = Schema.decodeSync(DeletionScope)({ _tag: "record", recordId: "record-a" });
const receipt = (outcome: unknown) =>
  decodeReceipt({ actor: "account-a", accountRevision: 2, outcome });
const applied = receipt({ _tag: "applied", refs: [{ _tag: "controls" }] });
const heldStatus = (projectId: string) =>
  decodeStatus({
    projectId,
    localProjects: [],
    distillOffers: [],
    availability: { kind: "held", accountId: "account-a", reason: "relink-required" },
    link: { kind: "unlinked" },
    uploads: { pending: 0, rejected: 0, held: [{ reason: "capacity", count: 2 }] },
  });
const idleChecks = {
  checking: new Set(),
  statuses: new Map(),
  failed: new Map(),
  checkedAt: new Map(),
};
const checkedAt = DateTime.makeUnsafe("2026-11-09T09:30:00.000Z");

const success = <A>(value: A): AtomCommandResult<A, unknown> => AsyncResult.success(value);

function harness(answers: Partial<FlowPorts> = {}) {
  const controls: DirectAccountControlCommand[] = [];
  const controlCalls: Array<{
    readonly command: DirectAccountControlCommand;
    readonly reviewedPreviewDigest?: string;
  }> = [];
  const queries: AccountQuery[] = [];
  const statuses: Array<readonly [EnvironmentId, ProjectId]> = [];
  const removed: Array<readonly [EnvironmentId, AccountId]> = [];
  const flow = createFlow({
    isCurrent: answers.isCurrent ?? (() => true),
    now: () => checkedAt,
    control: (command, options) => {
      controls.push(command);
      controlCalls.push({
        command,
        ...(options?.reviewedPreviewDigest === undefined
          ? {}
          : { reviewedPreviewDigest: options.reviewedPreviewDigest }),
      });
      return answers.control?.(command, options) ?? Promise.resolve(success(applied));
    },
    query: (query) => {
      queries.push(query);
      return (
        answers.query?.(query) ?? Promise.resolve(success(decodeResult({ _tag: "not-found" })))
      );
    },
    status: (environmentId, input) => {
      statuses.push([environmentId, input.projectId]);
      return (
        answers.status?.(environmentId, input) ??
        Promise.resolve(success(heldStatus(input.projectId)))
      );
    },
    removeHeld: (environmentId, accountId) => {
      removed.push([environmentId, accountId]);
      return answers.removeHeld?.(environmentId, accountId) ?? Promise.resolve(success(undefined));
    },
    enqueue: (environmentId, input) =>
      answers.enqueue?.(environmentId, input) ??
      Promise.resolve(success({ kind: "queued", units: 1 })),
  });
  return { flow, sent: { controls, controlCalls, queries, statuses, removed } };
}

const access = (
  environmentId: EnvironmentId,
  overrides: Partial<Omit<EnvironmentAccess, "environmentId">> = {},
): EnvironmentAccess => ({
  environmentId,
  name: environmentId.toUpperCase(),
  connected: true,
  canWriteSettings: true,
  canReadFiles: true,
  ...overrides,
});
const projectOnA = { environmentId: envA, localProjectId: projectA, name: "Project A" };
const targetA: CheckTarget = {
  environmentId: envA,
  name: "ENV-A",
  projectId: projectA,
  accountId: AccountId.make("account-a"),
};

const decodeDeletionScope = Schema.decodeSync(DeletionScope);
const decodeRecordRef = Schema.decodeSync(RecordRef);
const archiveScope = decodeDeletionScope({ _tag: "account-archive" });
const cachedExact1Ref = decodeRecordRef({ recordId: "rec-01", revision: 1 });

describe("shared context flow", () => {
  it.each([
    {
      intent: { kind: "forget", label: "Forget", record },
      queries: [
        { _tag: "forget-preview", record },
        { _tag: "record-ids", recordIds: ["record-a"] },
      ],
      answer: {
        _tag: "forget-preview",
        preview: { record, units: [], collateral: [], digest: "a".repeat(64) },
      },
      title: "Forget this memory?",
      confirm: { _tag: "forget-memory", record, previewDigest: "a".repeat(64) },
    },
    {
      intent: { kind: "delete", label: "Delete", scope: recordScope },
      queries: [{ _tag: "deletion-preview", scope: recordScope }],
      answer: {
        _tag: "deletion-preview",
        preview: { scope: recordScope, unitCount: 2, derived: [], digest: "b".repeat(64) },
      },
      title: "Delete this record?",
      confirm: { _tag: "delete-scope", scope: recordScope, previewDigest: "b".repeat(64) },
    },
  ] as const)(
    "[control:sc-destroy-fresh-preview] $intent.kind confirms only the digest of a fresh preview and drops Confirm when it goes stale",
    async ({ intent, queries, answer, title, confirm }) => {
      const { flow, sent } = harness({
        query: async () => success(decodeResult(answer)),
        control: async () => success(receipt({ _tag: "rejected", reason: "stale-preview" })),
      });
      await flow.run(intent, data);
      const review = flow.getSnapshot().step;
      expect(sent.queries).toEqual(queries);
      expect(sent.controls).toEqual([]);
      expect(review).toMatchObject({
        kind: "review",
        title,
        destructive: true,
        confirm: { kind: "control", command: confirm },
      });
      if (review?.kind !== "review" || review.confirm === null) throw new Error("no review step");

      await flow.run(review.confirm, data);
      expect(sent.controls).toEqual([confirm]);
      expect(flow.getSnapshot()).toEqual({
        step: { ...review, confirm: null },
        notice: {
          tone: "error",
          text: "This preview changed. Review a new preview before you confirm.",
        },
        pending: false,
        checks: idleChecks,
      });
    },
  );

  it("[control:sc-req-forget-subject] SCP-REQ-1 shows the memory text and scope when an agent asks to forget a memory that is not loaded", async () => {
    const memory = decodeRecord({
      recordId: "record-a",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "project", sharedProjectId: "project-a" },
        claim: "Build the relay HTTP app once per isolate.",
        basis: "repository-observation",
        evidence: [],
      },
    });
    const request = decodeRequest({
      requestId: "request-a",
      proposer: { _tag: "thread-agent", threadId: "thread-a", driver: "claudeAgent" },
      environmentId: "env-a",
      command: { _tag: "forget-memory", record, previewDigest: "a".repeat(64) },
      state: "pending",
      changedAt: 1,
    });
    const unloaded: SharedContextAccountData = {
      ...data,
      overview: { ...data.overview, sharedProjects: [project], pendingRequests: [request] },
    };
    const { flow, sent } = harness({
      query: async (query) =>
        success(
          decodeResult(
            query._tag === "record-ids"
              ? { _tag: "records", records: [memory], next: null }
              : {
                  _tag: "forget-preview",
                  preview: {
                    record,
                    units: [{ sourceUnitId: "unit-a" }, { sourceUnitId: "unit-b" }],
                    collateral: [],
                    digest: "a".repeat(64),
                  },
                },
          ),
        ),
    });

    await flow.run(
      {
        kind: "query",
        label: "Review",
        query: { _tag: "forget-preview", record },
        request: { ...request, change: "Forget a memory" },
      },
      unloaded,
    );

    expect(flow.getSnapshot().step).toEqual({
      kind: "review",
      title: "Forget this memory?",
      text: "Requested: Forget a memory.\n\nBuild the relay HTTP app once per isolate.\nApplies to: CoCode\n\nThis memory and 2 evidence items stop being used in briefs and day dream.",
      confirm: {
        kind: "control",
        label: "Approve: Forget a memory",
        command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
        destructive: true,
      },
      lines: [],
      destructive: true,
    });
    expect(sent.queries).toEqual([
      { _tag: "forget-preview", record },
      { _tag: "record-ids", recordIds: ["record-a"] },
    ]);
  });

  it("names the records that a deletion affects when they are not on the loaded page", async () => {
    const memory = decodeRecord({
      recordId: "record-x",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use pnpm.",
        basis: "owner-input",
        evidence: [],
      },
    });
    const scope = decodeDeletionScope({
      _tag: "source-units",
      sourceUnitIds: ["unit-a"],
    });
    const { flow, sent } = harness({
      query: async (query) =>
        success(
          decodeResult(
            query._tag === "record-ids"
              ? { _tag: "records", records: [memory], next: null }
              : {
                  _tag: "deletion-preview",
                  preview: {
                    scope,
                    unitCount: 1,
                    derived: [
                      { record: { recordId: "record-x", revision: 1 }, outcome: "invalidated" },
                    ],
                    digest: "a".repeat(64),
                  },
                },
          ),
        ),
    });
    await flow.run({ kind: "delete", label: "Delete", scope }, data);
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "review",
      text: "1 captured item will be removed.\nUse pnpm.: Deleted, no evidence left\n\nThis does not delete local provider history.",
    });
    expect(sent.queries).toEqual([
      { _tag: "deletion-preview", scope },
      { _tag: "record-ids", recordIds: ["record-x"] },
    ]);
  });

  it("[control:sco-s1-preview-witness-flow] batches preview lookups into one record-ids query, requires exact revision matches, enforces the 20-name budget, and discloses omitted.derived", async () => {
    const memoryOf = (id: string, revision: number, claim: string) =>
      decodeRecord({
        recordId: id,
        revision,
        changedAt: revision,
        author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
        body: {
          _tag: "memory",
          scope: { _tag: "personal" },
          claim,
          basis: "owner-input",
          evidence: [],
        },
      });

    const cachedExact1 = memoryOf("rec-01", 1, "Exact cached memory 1");
    const cachedExact2 = memoryOf("rec-02", 3, "Exact cached memory 2");
    const cachedStale = memoryOf("rec-03", 1, "STALE CACHED TEXT MUST NOT SHOW");
    const loadedData: SharedContextAccountData = {
      ...data,
      records: [cachedExact1, cachedExact2, cachedStale],
    };

    const derived = Array.from({ length: 22 }, (_, index) => {
      const n = String(index + 1).padStart(2, "0");
      return {
        record: {
          recordId: `rec-${n}`,
          revision: index === 1 ? 3 : index === 2 ? 2 : 1,
        },
        outcome: "invalidated" as const,
      };
    });

    const { flow, sent } = harness({
      query: async (query) => {
        if (query._tag === "deletion-preview") {
          return success(
            decodeResult({
              _tag: "deletion-preview",
              preview: {
                scope: archiveScope,
                unitCount: 5,
                derived,
                digest: "c".repeat(64),
                omitted: { derived: 3 },
              },
            }),
          );
        }
        if (query._tag === "record-ids") {
          return success(
            decodeResult({
              _tag: "records",
              records: query.recordIds.map((id) =>
                id === "rec-03"
                  ? memoryOf("rec-03", 2, "Fresh rev-2 memory 3")
                  : memoryOf(id, 1, `Fetched ${id}`),
              ),
              next: null,
            }),
          );
        }
        return success(decodeResult({ _tag: "not-found" }));
      },
    });

    await flow.run({ kind: "delete", label: "Delete archive", scope: archiveScope }, loadedData);
    const step = flow.getSnapshot().step;
    if (step?.kind !== "review") throw new Error("Expected review step");

    // Exactly 1 deletion-preview (summary: true) + 1 batched record-ids (NOT 20 sequential record queries).
    expect(sent.queries).toHaveLength(2);
    expect(sent.queries[0]).toEqual({
      _tag: "deletion-preview",
      scope: archiveScope,
      summary: true,
    });
    expect(sent.queries[1]).toEqual({
      _tag: "record-ids",
      recordIds: [
        "rec-03",
        ...Array.from({ length: 17 }, (_, i) => `rec-${String(i + 4).padStart(2, "0")}`),
      ],
    });
    expect(step.text).toContain("Exact cached memory 1: Deleted, no evidence left");
    expect(step.text).toContain("Exact cached memory 2: Deleted, no evidence left");
    expect(step.text).toContain("Fresh rev-2 memory 3: Deleted, no evidence left");
    expect(step.text).not.toContain("STALE CACHED TEXT MUST NOT SHOW");
    expect(step.text).toContain("Fetched rec-20: Deleted, no evidence left");
    // Past the 20-name budget: shows IDs / extra count instead of fetching rec-21 and rec-22.
    expect(step.text).toContain("rec-21");
    expect(step.text).toContain("rec-22");
    // Discloses preview.omitted.derived.
    expect(step.text).toContain("3 additional affected records are omitted from this preview");

    // Rejects stale-revision reuse even when relay lookup returns an older revision or omits it.
    const staleHarness = harness({
      query: async (query) => {
        if (query._tag === "deletion-preview") {
          return success(
            decodeResult({
              _tag: "deletion-preview",
              preview: {
                scope: archiveScope,
                unitCount: 1,
                derived: [{ record: { recordId: "rec-03", revision: 2 }, outcome: "invalidated" }],
                digest: "d".repeat(64),
              },
            }),
          );
        }
        return success(
          decodeResult({
            _tag: "records",
            records: [cachedStale],
            next: null,
          }),
        );
      },
    });
    await staleHarness.flow.run(
      { kind: "delete", label: "Delete archive", scope: archiveScope },
      loadedData,
    );
    const staleStep = staleHarness.flow.getSnapshot().step;
    if (staleStep?.kind !== "review") throw new Error("Expected review step");
    expect(staleStep.text).not.toContain("STALE CACHED TEXT MUST NOT SHOW");
    expect(staleStep.text).toContain("Related shared record: Deleted, no evidence left");

    // Forget preview batches unloaded subject + 19 collateral in a single record-ids query.
    const collateral = Array.from({ length: 19 }, (_, index) => ({
      record: { recordId: `col-${String(index + 1).padStart(2, "0")}`, revision: 1 },
      outcome: "keeps-other-support" as const,
    }));
    const forgetHarness = harness({
      query: async (query) => {
        if (query._tag === "forget-preview") {
          return success(
            decodeResult({
              _tag: "forget-preview",
              preview: { record, units: [], collateral, digest: "e".repeat(64) },
            }),
          );
        }
        return success(
          decodeResult({
            _tag: "records",
            records:
              query._tag === "record-ids"
                ? query.recordIds.map((id) => memoryOf(id, 1, `Memory ${id}`))
                : [],
            next: null,
          }),
        );
      },
    });
    await forgetHarness.flow.run({ kind: "forget", label: "Forget", record }, data);
    expect(forgetHarness.sent.queries).toEqual([
      { _tag: "forget-preview", record },
      {
        _tag: "record-ids",
        recordIds: ["record-a", ...collateral.map((item) => item.record.recordId)],
      },
    ]);
    const forgetStep = forgetHarness.flow.getSnapshot().step;
    if (forgetStep?.kind !== "review") throw new Error("Expected review step");
    expect(forgetStep.text).toContain("Memory record-a");
    expect(forgetStep.text).toContain("Memory col-19: Kept, has other evidence");

    // Skips record-ids completely when subject and collateral are already cached at exact revision.
    const cachedForget = harness({
      query: async () =>
        success(
          decodeResult({
            _tag: "forget-preview",
            preview: {
              record: { recordId: "rec-01", revision: 1 },
              units: [],
              collateral: [
                { record: { recordId: "rec-02", revision: 3 }, outcome: "keeps-other-support" },
              ],
              digest: "f".repeat(64),
            },
          }),
        ),
    });
    await cachedForget.flow.run(
      {
        kind: "forget",
        label: "Forget",
        record: cachedExact1Ref,
      },
      loadedData,
    );
    expect(cachedForget.sent.queries).toEqual([
      { _tag: "forget-preview", record: { recordId: "rec-01", revision: 1 } },
    ]);
  });

  it("[control:sc-destroy-confirm-consequence] sends a confirmed control only after Confirm", async () => {
    const unlink = decodeCommand({
      _tag: "unlink-project",
      environmentId: envA,
      localProjectId: projectA,
      expectedGeneration: 1,
    });
    const text =
      "Unlink this project? New capture and brief delivery stop. Retained history stays until you delete it.";
    const { flow, sent } = harness();
    await flow.run({ kind: "control", label: "Unlink", command: unlink, confirmation: text }, data);
    const step = flow.getSnapshot().step;
    expect(step).toMatchObject({ kind: "confirm", title: "Unlink", text, destructive: false });
    expect(sent.controls).toEqual([]);
    if (step?.kind !== "confirm") throw new Error("no confirm step");

    await flow.run(step.confirm, data);
    expect(sent.controls).toEqual([unlink]);
    expect(flow.getSnapshot()).toEqual({
      step: null,
      notice: { tone: "success", text: "Saved." },
      pending: false,
      checks: idleChecks,
    });
  });

  it("queues an approved import again and says why when the environment cannot queue it", async () => {
    const calls: unknown[] = [];
    const { flow } = harness({
      enqueue: async (environmentId, input) => {
        calls.push([environmentId, input]);
        return success({ kind: "unavailable", reason: "relay-unreachable" });
      },
    });
    await flow.run(
      {
        kind: "retry-import",
        label: "Queue upload",
        environmentId: envA,
        previewId: ImportPreviewId.make("preview-a"),
        importGrantId: ImportGrantId.make("grant-a"),
      },
      data,
    );
    expect(calls).toEqual([[envA, { previewId: "preview-a", importGrantId: "grant-a" }]]);
    expect(flow.getSnapshot().notice).toEqual({
      tone: "error",
      text: "The import was not queued. CoCode Connect cannot be reached from this environment. Try again when it is online.",
    });
  });

  it("[control:sc-destroy-clear-held] clears held data after a destructive confirm and forgets the stale check", async () => {
    const { flow, sent } = harness();
    await flow.checkEnvironments([targetA]);
    const status = flow.getSnapshot().checks.statuses.get(envA);
    if (status === undefined) throw new Error("no status");
    expect(clearHeldData(access(envA, { canWriteSettings: false }), status)).toBeNull();
    const intent = clearHeldData(access(envA), status);
    if (intent === null) throw new Error("no intent");

    await flow.run(intent, data);
    const step = flow.getSnapshot().step;
    expect(step).toMatchObject({
      kind: "confirm",
      title: "Clear held data",
      text: "Clear held local shared data on ENV-A? This environment needed a new link. After you link it again in CoCode Connect, clear the held data to share from it again. Uploads that were not sent are discarded. Cloud history stays.",
      destructive: true,
    });
    expect(sent.removed).toEqual([]);
    if (step?.kind !== "confirm") throw new Error("no confirm step");

    await flow.run(step.confirm, data);
    expect(sent.removed).toEqual([[envA, "account-a"]]);
    expect(flow.getSnapshot()).toEqual({
      step: null,
      notice: { tone: "success", text: "Held local data cleared. Cloud history stays unchanged." },
      pending: false,
      checks: idleChecks,
    });
  });

  it("[control:sc-flow-pending] keeps the step through a thrown port and ignores Escape and a second press while pending", async () => {
    const failed = Promise.withResolvers<AtomCommandResult<ControlReceipt, unknown>>();
    const { flow, sent } = harness({ control: () => failed.promise });
    const capture = decodeCommand({
      _tag: "set-capture",
      target: { _tag: "account" },
      enabled: false,
    });
    await flow.run(
      { kind: "control", label: "Pause capture", command: capture, confirmation: "Pause?" },
      data,
    );
    const step = flow.getSnapshot().step;
    if (step?.kind !== "confirm") throw new Error("no confirm step");

    const running = flow.run(step.confirm, data);
    const repeated = flow.run(step.confirm, data);
    flow.close();
    expect(flow.getSnapshot()).toMatchObject({ step, pending: true });
    failed.reject(new Error("socket closed"));
    await Promise.all([running, repeated]);

    expect(sent.controls).toEqual([capture]);
    expect(flow.getSnapshot()).toMatchObject({
      step,
      notice: { tone: "error", text: "socket closed" },
      pending: false,
    });
    flow.close();
    expect(flow.getSnapshot()).toMatchObject({ step: null, notice: null });
  });

  it("asks before Link project moves a linked checkout to another shared project", async () => {
    const { flow, sent } = harness();
    const linked: SharedContextAccountData = {
      ...data,
      overview: decodeAccountOverview({
        ...encodeAccountOverview(data.overview),
        sharedProjects: [
          { sharedProjectId: "project-a", name: "CoCode", changedAt: 1 },
          { sharedProjectId: "project-b", name: "Relay", changedAt: 1 },
        ],
        environments: [{ environmentId: "env-a", state: "bound", lastSyncedRevision: null }],
        links: [
          {
            environmentId: "env-a",
            localProjectId: "project-a",
            sharedProjectId: "project-a",
            generation: 3,
            state: "active",
            captureEnabled: true,
            captureChangedAt: 1,
          },
        ],
      }),
    };
    const linkProject = buildPage(
      linked,
      {
        environments: [access(envA)],
        projects: [projectOnA],
        destination: () => null,
        checks: new Map(),
        checkTimes: { overviewLoadedAt: checkedAt, checkedAt: new Map() },
        failed: new Map(),
        formatTime: DateTime.formatIso,
      },
      "memories",
      firstPages,
    ).projects.link;
    if (linkProject?.kind !== "form") throw new Error("Expected the Link project form");
    expect(linkProject.form.fields[0]?.choices).toEqual([
      { value: '["env-a","project-a"]', label: "Project A · ENV-A (linked to CoCode)" },
    ]);
    await flow.run(linkProject, linked);
    await flow.submit({ local: '["env-a","project-a"]', shared: "project-b" });
    expect(sent.controls).toEqual([]);
    const step = flow.getSnapshot().step;
    expect(step).toMatchObject({
      kind: "confirm",
      text: "Move Project A on ENV-A from CoCode to Relay? Capture turns off until you turn it on again.",
    });
    if (step?.kind !== "confirm") throw new Error("Expected a move confirmation");
    await flow.run(step.confirm, linked);
    expect(sent.controls).toEqual([
      {
        _tag: "confirm-project-link",
        environmentId: envA,
        localProjectId: projectA,
        sharedProjectId: "project-b",
        expectedGeneration: 3,
      },
    ]);
  });

  it("[control:sc-flow-form-receipt] keeps a form open with its rejected receipt and closes it once saved", async () => {
    const answers = [success(receipt({ _tag: "rejected", reason: "capacity" })), success(applied)];
    const { flow, sent } = harness({
      control: async () => answers.shift() ?? success(applied),
    });
    await flow.run({ kind: "form", label: "Turn on", form: capacityForm() }, null);
    const step = flow.getSnapshot().step;

    await flow.submit({ limit: "" });
    expect(sent.controls).toEqual([]);
    expect(flow.getSnapshot()).toMatchObject({
      step,
      notice: { tone: "error", text: "Archive limit in MB is required." },
    });

    await flow.submit({ limit: "30" });
    expect(flow.getSnapshot()).toMatchObject({
      step,
      notice: {
        tone: "error",
        text: "The archive has reached its limit. Increase the limit or delete history.",
      },
    });

    await flow.submit({ limit: "30" });
    const enable = { _tag: "enable-shared-context", limitBytes: 30 * 1_048_576 };
    expect(sent.controls).toEqual([enable, enable]);
    expect(flow.getSnapshot()).toMatchObject({
      step: null,
      notice: { tone: "success", text: "Saved." },
    });
  });

  it("[control:sc-switch-flow-fence] drops a step and a model check when the account changes and keeps a step across a same-account token refresh", async () => {
    const registry = AtomRegistry.make();
    try {
      setManagedRelaySession(registry, {
        accountId: "account-a",
        readClerkToken: async () => "token-1",
      });
      const session = registry.get(managedRelaySessionAtom);
      const answers: Array<PromiseWithResolvers<AtomCommandResult<AccountQueryResult, unknown>>> =
        [];
      const statusAnswer =
        Promise.withResolvers<AtomCommandResult<SharedContextStatusResult, unknown>>();
      const { flow, sent } = harness({
        isCurrent: () => registry.get(managedRelaySessionAtom) === session,
        query: () => {
          const answer = Promise.withResolvers<AtomCommandResult<AccountQueryResult, unknown>>();
          answers.push(answer);
          return answer.promise;
        },
        status: () => statusAnswer.promise,
      });
      const preview = success(
        decodeResult({
          _tag: "deletion-preview",
          preview: { scope: recordScope, unitCount: 2, derived: [], digest: "b".repeat(64) },
        }),
      );
      const remove = { kind: "delete", label: "Delete", scope: recordScope } as const;

      const refreshed = flow.run(remove, data);
      setManagedRelaySession(registry, {
        accountId: "account-a",
        readClerkToken: async () => "token-2",
      });
      answers[0]?.resolve(preview);
      await refreshed;
      expect(flow.getSnapshot().step).toMatchObject({
        kind: "review",
        title: "Delete this record?",
      });

      const switched = flow.run(remove, data);
      const checking = flow.checkEnvironments([targetA]);
      setManagedRelaySession(registry, {
        accountId: "account-b",
        readClerkToken: async () => "token-3",
      });
      statusAnswer.resolve(success(heldStatus(projectA)));
      await checking;
      expect(flow.getSnapshot().checks).toEqual(idleChecks);
      answers[1]?.resolve(preview);
      await switched;
      expect(flow.getSnapshot()).toEqual({
        step: null,
        notice: null,
        pending: false,
        checks: idleChecks,
      });

      await flow.run(remove, data);
      await flow.checkEnvironments([targetA]);
      expect(sent.queries).toHaveLength(2);
      expect(sent.statuses).toEqual([[envA, projectA]]);
      expect(sent.controls).toEqual([]);
    } finally {
      registry.dispose();
    }
  });

  it("[control:sc-perm-model-lookup] checks each eligible environment once, also while another check runs, and names every skipped one", async () => {
    const answer = Promise.withResolvers<AtomCommandResult<SharedContextStatusResult, unknown>>();
    const { flow, sent } = harness({
      status: (environmentId) =>
        environmentId === envE ? Promise.reject(new Error("lost")) : answer.promise,
    });
    const environments = [
      access(envA),
      access(envB, { canWriteSettings: false }),
      access(envC, { connected: false }),
      access(envD),
      access(envE),
    ];
    const projects = [
      projectOnA,
      { environmentId: envB, localProjectId: ProjectId.make("project-b"), name: "Project B" },
      { environmentId: envC, localProjectId: ProjectId.make("project-c"), name: "Project C" },
      { environmentId: envE, localProjectId: projectE, name: "Project E" },
    ];
    const bound: SharedContextAccountData = {
      ...data,
      overview: {
        ...data.overview,
        environments: environments.map((environment) => ({
          environmentId: environment.environmentId,
          state: "bound",
          lastSyncedRevision: null,
        })),
      },
    };
    const checkModels = buildPage(
      bound,
      {
        environments,
        projects,
        destination: () => null,
        checks: new Map(),
        checkTimes: { overviewLoadedAt: checkedAt, checkedAt: new Map() },
        failed: new Map(),
        formatTime: DateTime.formatIso,
      },
      "memories",
      firstPages,
    ).dayDream.checkModels;

    const onlyA = checkModels.targets.filter((target) => target.environmentId === envA);
    const single = flow.checkEnvironments(onlyA);
    const first = flow.checkEnvironments(checkModels.targets);
    const second = flow.checkEnvironments(checkModels.targets);
    expect(flow.getSnapshot().checks.checking).toEqual(new Set([envA, envE]));
    expect(isChecking(flow.getSnapshot().checks, onlyA)).toBe(true);
    answer.resolve(success(heldStatus(projectA)));
    await Promise.all([single, first, second]);
    expect(isChecking(flow.getSnapshot().checks, onlyA)).toBe(false);

    expect(sent.statuses).toEqual([
      [envA, projectA],
      [envE, projectE],
    ]);
    expect(checkModels.skipped).toEqual([
      {
        environmentId: envB,
        reason: "Connect to ENV-B with settings access first.",
      },
      { environmentId: envC, reason: "Connect to ENV-C from this device first." },
      { environmentId: envD, reason: "No project on ENV-D." },
    ]);
    expect(flow.getSnapshot().checks).toEqual({
      checking: new Set(),
      statuses: new Map([[envA, heldStatus(projectA)]]),
      failed: new Map([[envE, "Could not check ENV-E. Try again."]]),
      checkedAt: new Map([[envA, checkedAt]]),
    });
  });

  it("[control:sc-offline-access-list] SCP-OFFLINE-2 maps paired and relay-only environments to one access list", () => {
    expect(
      environmentAccess({
        paired: [
          {
            environmentId: envA,
            label: "MacBook Pro",
            connection: { phase: "connected" },
            serverConfig: {},
          },
          {
            environmentId: envB,
            label: "meulyn",
            connection: { phase: "connected" },
            serverConfig: null,
          },
          {
            environmentId: envC,
            label: "Studio",
            connection: { phase: "reconnecting" },
            serverConfig: {},
          },
        ],
        settingsWrite: new Set([envA, envB]),
        filesystemRead: new Set([envA]),
        linked: [
          { environmentId: envA, label: "Relay label of MacBook Pro" },
          { environmentId: envD, label: "Old Mac" },
        ],
      }),
    ).toEqual([
      {
        environmentId: envA,
        name: "MacBook Pro",
        connected: true,
        canWriteSettings: true,
        canReadFiles: true,
      },
      {
        environmentId: envB,
        name: "meulyn",
        connected: false,
        canWriteSettings: true,
        canReadFiles: false,
      },
      {
        environmentId: envC,
        name: "Studio",
        connected: false,
        canWriteSettings: false,
        canReadFiles: false,
      },
      {
        environmentId: envD,
        name: "Old Mac",
        connected: false,
        canWriteSettings: false,
        canReadFiles: false,
      },
    ]);
  });

  it.each([
    {
      name: "a connected environment with file access",
      chosen: "env-a",
      picker: { kind: "browse", environmentId: envA },
    },
    {
      name: "an offline environment",
      chosen: "env-c",
      picker: {
        kind: "typed",
        reason: "ENV-C is not connected from this device. Type the folder path.",
      },
    },
    {
      name: "an environment without file access",
      chosen: "env-b",
      picker: {
        kind: "typed",
        reason: "This connection cannot read files on ENV-B. Type the folder path.",
      },
    },
    {
      name: "no chosen environment",
      chosen: "",
      picker: { kind: "typed", reason: "Choose an environment to browse its folders." },
    },
  ] as const)(
    "[control:sc-perm-folder-picker] offers the folder picker for $name",
    ({ chosen, picker }) => {
      const environments = [
        access(envA),
        access(envB, { canReadFiles: false }),
        access(envC, { connected: false }),
      ];
      expect(folderPicker(environments, chosen)).toEqual(picker);
    },
  );

  it("[control:sco-s3-reviewed-digest-flow] forwards reviewedPreviewDigest on approval, handles stale-preview C change, and blocks stale legacy relay writes", async () => {
    const digestA = "a".repeat(64);
    const digestB = "b".repeat(64);
    const digestC = "c".repeat(64);
    const pendingReq = decodeRequest({
      requestId: "req-reviewed",
      proposer: { _tag: "routine", runId: "run-a" },
      environmentId: "env-a",
      command: {
        _tag: "delete-scope",
        scope: { _tag: "shared-project", sharedProjectId: "project-a" },
        previewDigest: digestA,
      },
      state: "pending",
      changedAt: 1,
    });
    const reviewIntent = {
      kind: "query" as const,
      label: "Review",
      query: {
        _tag: "deletion-preview" as const,
        scope: {
          _tag: "shared-project" as const,
          sharedProjectId:
            pendingReq.command._tag === "delete-scope" &&
            pendingReq.command.scope._tag === "shared-project"
              ? pendingReq.command.scope.sharedProjectId
              : (() => {
                  throw new Error("scope");
                })(),
        },
      },
      request: { ...pendingReq, change: "Delete shared history: project-a" },
    };

    // 1. Legacy relay (no reviewedPreviewDigest capability) with stale stored digest A vs fresh B sends 0 control writes.
    const legacyData: SharedContextAccountData = {
      ...data,
      overview: { ...data.overview, pendingRequests: [pendingReq] },
    };
    const legacy = harness({
      query: async () =>
        success(
          decodeResult({
            _tag: "deletion-preview",
            preview: {
              scope: { _tag: "shared-project", sharedProjectId: "project-a" },
              unitCount: 5,
              derived: [],
              digest: digestB,
            },
          }),
        ),
    });
    await legacy.flow.run(reviewIntent, legacyData);
    const legacyStep = legacy.flow.getSnapshot().step;
    expect(legacyStep?.kind).toBe("review");
    if (legacyStep?.kind === "review") {
      expect(legacyStep.confirm).toBeNull();
      expect(legacyStep.text).toContain("this relay cannot approve it against the new preview");
    }
    expect(legacy.sent.controlCalls).toEqual([]);

    // 2. Capable relay: user reviews B, target changes to C before submit -> stale-preview leaves request pending, then fresh review of C approves with C.
    const capableData: SharedContextAccountData = {
      ...data,
      overview: {
        ...data.overview,
        capabilities: { reviewedPreviewDigest: true },
        pendingRequests: [pendingReq],
      },
    };
    let currentDigest = digestB;
    const capable = harness({
      query: async () =>
        success(
          decodeResult({
            _tag: "deletion-preview",
            preview: {
              scope: { _tag: "shared-project", sharedProjectId: "project-a" },
              unitCount: currentDigest === digestB ? 5 : 6,
              derived: [],
              digest: currentDigest,
            },
          }),
        ),
      control: async (_cmd, options) =>
        success(
          receipt(
            options?.reviewedPreviewDigest === currentDigest
              ? { _tag: "deletion-accepted", deletionId: "del-1", state: "accepted" }
              : { _tag: "rejected", reason: "stale-preview" },
          ),
        ),
    });
    await capable.flow.run(reviewIntent, capableData);
    const stepB = capable.flow.getSnapshot().step;
    if (stepB?.kind !== "review" || stepB.confirm === null) throw new Error("Expected confirm B");
    // Target changes to C before user confirms B.
    currentDigest = digestC;
    await capable.flow.run(stepB.confirm, capableData);
    expect(capable.sent.controlCalls).toEqual([
      {
        command: { _tag: "decide-control-request", requestId: "req-reviewed", decision: "accept" },
        reviewedPreviewDigest: digestB,
      },
    ]);
    expect(capable.flow.getSnapshot()).toMatchObject({
      step: { kind: "review", confirm: null },
      notice: {
        tone: "error",
        text: "This preview changed. Review a new preview before you confirm.",
      },
    });
    // Fresh review loads C and succeeds with reviewedPreviewDigest: C.
    await capable.flow.run(reviewIntent, capableData);
    const stepC = capable.flow.getSnapshot().step;
    if (stepC?.kind !== "review" || stepC.confirm === null) throw new Error("Expected confirm C");
    await capable.flow.run(stepC.confirm, capableData);
    expect(capable.sent.controlCalls[1]).toEqual({
      command: { _tag: "decide-control-request", requestId: "req-reviewed", decision: "accept" },
      reviewedPreviewDigest: digestC,
    });
    expect(capable.flow.getSnapshot()).toMatchObject({
      step: null,
      notice: { tone: "success", text: "Deleted." },
    });
  });

  it("[control:b02-batch-flow] resolves forget-batch-preview, handles stale-preview and not-enabled, and returns partial batch receipts", async () => {
    const digest = "f".repeat(64);
    const makeMemory = (id: string, claim: string) =>
      decodeRecord({
        recordId: id,
        revision: 1,
        changedAt: 1,
        author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
        body: {
          _tag: "memory",
          scope: { _tag: "personal" },
          claim,
          basis: "owner-input",
          evidence: [],
        },
      });
    const loadedMem = makeMemory("mem-1", "Loaded memory");
    const offPageMem = makeMemory("mem-2", "Off-page memory");
    const collateralRecords = Array.from({ length: 22 }, (_, i) =>
      makeMemory(`col-${i + 1}`, `Collateral ${i + 1}`),
    );
    const recordLookupCalls: Array<AccountQuery> = [];
    const flowData: SharedContextAccountData = { ...data, records: [loadedMem] };

    const forgetHarness = harness({
      query: async (q) => {
        recordLookupCalls.push(q);
        if (q._tag === "forget-batch-preview") {
          return success(
            decodeResult({
              _tag: "forget-batch-preview",
              preview: {
                records: [
                  { recordId: "mem-1", revision: 1 },
                  { recordId: "mem-2", revision: 1 },
                ],
                units: [{ sourceUnitId: "u-1" }],
                collateral: collateralRecords.map((r) => ({
                  record: { recordId: r.recordId, revision: r.revision },
                  outcome: "remains-without-evidence" as const,
                })),
                digest,
              },
            }),
          );
        }
        return success(
          decodeResult({
            _tag: "records",
            records: [offPageMem, ...collateralRecords.slice(0, 20)],
            next: null,
          }),
        );
      },
      control: async () =>
        success(
          receipt({
            _tag: "batch",
            items: [{ _tag: "rejected", reason: "stale-preview" }],
          }),
        ),
    });

    await forgetHarness.flow.run(
      {
        kind: "forget-batch",
        label: "Forget",
        records: [
          decodeRecordRef({ recordId: "mem-1", revision: 1 }),
          decodeRecordRef({ recordId: "mem-2", revision: 1 }),
        ],
      },
      flowData,
    );
    const reviewStep = forgetHarness.flow.getSnapshot().step;
    expect(reviewStep?.kind).toBe("review");
    if (reviewStep?.kind !== "review" || reviewStep.confirm === null) {
      throw new Error("Expected review step with confirm");
    }
    expect(reviewStep.text).toContain("Loaded memory");
    expect(reviewStep.text).toContain("Off-page memory");
    expect(reviewStep.text).toContain("2 more affected records: col-21, col-22");
    expect(recordLookupCalls.some((q) => q._tag === "record-ids")).toBe(true);

    const staleReceipt = await forgetHarness.flow.run(reviewStep.confirm, flowData);
    expect(staleReceipt?.outcome).toEqual({
      _tag: "batch",
      items: [{ _tag: "rejected", reason: "stale-preview" }],
    });
    expect(forgetHarness.flow.getSnapshot()).toMatchObject({
      step: { kind: "review", confirm: null },
      notice: {
        tone: "error",
        text: "This preview changed. Review a new preview before you confirm.",
      },
    });

    const legacyHarness = harness({
      query: async () => success(decodeResult({ _tag: "not-enabled" })),
    });
    await legacyHarness.flow.run(
      {
        kind: "forget-batch",
        label: "Forget",
        records: [decodeRecordRef({ recordId: "mem-1", revision: 1 })],
      },
      flowData,
    );
    expect(legacyHarness.flow.getSnapshot()).toMatchObject({
      step: null,
      notice: {
        tone: "error",
        text: "Batch actions are not available on this relay yet. Forget memories one at a time instead.",
      },
    });

    const partialHarness = harness({
      control: async () =>
        success(
          receipt({
            _tag: "batch",
            items: [
              { _tag: "applied", refs: [{ _tag: "record", recordId: "r-1" }] },
              { _tag: "rejected", reason: "stale-revision" },
              { _tag: "applied", refs: [{ _tag: "record", recordId: "r-3" }] },
            ],
          }),
        ),
    });
    const partialReceipt = await partialHarness.flow.run(
      {
        kind: "control",
        label: "Dismiss",
        command: decodeDirectCommand({
          _tag: "batch-control",
          items: [
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "r-1", revision: 1 },
              resolution: "dismiss",
            },
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "r-2", revision: 1 },
              resolution: "dismiss",
            },
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "r-3", revision: 1 },
              resolution: "dismiss",
            },
          ],
        }),
      },
      flowData,
    );
    expect(partialReceipt?.outcome._tag).toBe("batch");
    expect(partialHarness.flow.getSnapshot()).toMatchObject({
      step: null,
      notice: { tone: "error", text: "Saved 2 of 3 items. 1 needed attention." },
    });
  });
});

describe("[prop:project-memory-save] confirming a project memory", () => {
  const intent = {
    kind: "remember",
    label: "Remember for this project",
    environmentId: envA,
    projectId: projectA,
    statement: "Check the relay.",
  } satisfies Intent;
  const initial = {
    _tag: "correct-memory",
    scope: { _tag: "project", sharedProjectId: project.sharedProjectId },
    statement: intent.statement,
    supersedes: null,
  } satisfies DirectAccountControlCommand;
  const statement = "Check the relay with vp.";
  const staged = (
    generation: number | null,
    pendingRequests: ReadonlyArray<ControlRequest> = [],
  ) => ({
    ...data,
    overview: decodeAccountOverview({
      ...encodeAccountOverview(data.overview),
      sharedProjects: [project],
      pendingRequests,
      environments: [{ environmentId: envA, state: "bound", lastSyncedRevision: 1 }],
      links:
        generation === null
          ? []
          : [
              {
                environmentId: envA,
                localProjectId: projectA,
                sharedProjectId: project.sharedProjectId,
                generation,
                state: "active",
                captureEnabled: false,
                captureChangedAt: 1,
              },
            ],
    }),
  });
  const linked = staged(1);
  const overview = (current = linked) =>
    success({ _tag: "overview", overview: current.overview } satisfies AccountQueryResult);
  it("holds the save across a relink and asks for new approval even when the project ID is unchanged", async () => {
    const { flow, sent } = harness({ query: async () => overview(staged(2)) });
    await flow.run(intent, linked);
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "form",
      form: { fields: [{ name: "statement", value: intent.statement }] },
    });
    await flow.submit({ statement });
    expect(sent.controls).toEqual([]);
    expect(flow.getSnapshot().notice?.tone).toBe("error");
  });

  it("[control:project-memory-save] never chooses a default destination, keeps capture off and retries only an unresolved save", async () => {
    let current = staged(null);
    const { flow, sent } = harness({
      query: async () => overview(current),
      control: async (command) => {
        if (command._tag === "confirm-project-link") current = linked;
        if (command._tag === "correct-memory" && sent.controls.length === 2)
          throw new Error("Lost reply");
        return success(applied);
      },
    });
    await flow.run(intent, current);
    await flow.submit({ shared: "" });
    expect(sent.controls).toEqual([]);
    await flow.submit({ shared: project.sharedProjectId });
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "form",
      form: { fields: [{ name: "statement", value: intent.statement }] },
    });
    await flow.submit({ statement });
    expect(flow.getSnapshot().notice?.text).toBe("Lost reply");
    await flow.submit({ statement });
    expect(sent.controls).toEqual([
      {
        _tag: "confirm-project-link",
        environmentId: envA,
        localProjectId: projectA,
        sharedProjectId: project.sharedProjectId,
        expectedGeneration: null,
      },
      { ...initial, statement },
      { ...initial, statement },
    ]);
    expect(flow.getSnapshot().step).toBeNull();
  });

  it("retains the new project across a failed link and a lost link response", async () => {
    const unlinked = staged(null);
    const empty: SharedContextAccountData = {
      ...unlinked,
      overview: { ...unlinked.overview, sharedProjects: [] },
    };
    let current = empty;
    const { flow, sent } = harness({
      query: async () => overview(current),
      control: async (command) => {
        if (command._tag === "create-shared-project") {
          current = staged(null);
          if (sent.controls.length === 1) throw new Error("Lost create response");
          return success(receipt({ _tag: "replayed", originalRevision: 1 }));
        }
        if (command._tag === "confirm-project-link") {
          if (sent.controls.length === 3) throw new Error("Could not link");
          current = linked;
          throw new Error("Lost link response");
        }
        return success(applied);
      },
    });
    await flow.run(intent, empty);
    await flow.submit({ name: project.name });
    expect(flow.getSnapshot().notice?.text).toBe("Lost create response");
    await flow.submit({ name: project.name });
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "form",
      form: { fields: [{ name: "shared", value: project.sharedProjectId }] },
    });
    await flow.submit({ shared: project.sharedProjectId });
    expect(flow.getSnapshot().notice?.text).toBe("Could not link");
    await flow.submit({ shared: project.sharedProjectId });
    expect(flow.getSnapshot().notice?.text).toBe("Lost link response");
    await flow.submit({ shared: project.sharedProjectId });
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "form",
      form: { fields: [{ name: "statement", value: intent.statement }] },
    });
    await flow.submit({ statement });
    const create = { _tag: "create-shared-project", name: project.name };
    const link = {
      _tag: "confirm-project-link",
      environmentId: envA,
      localProjectId: projectA,
      sharedProjectId: project.sharedProjectId,
      expectedGeneration: null,
    };
    expect(sent.controls).toEqual([create, create, link, link, { ...initial, statement }]);
  });
  it("requires a fresh decision for a new project and never redirects an approved write in flight", async () => {
    const other = decodeAccountOverview({
      ...encodeAccountOverview(linked.overview),
      links: linked.overview.links.map((item) => ({
        ...item,
        generation: 2,
        sharedProjectId: "other",
      })),
      sharedProjects: [project, { sharedProjectId: "other", name: "Other", changedAt: 2 }],
    });
    let current = { ...linked, overview: other };
    const { flow, sent } = harness({
      query: async () => overview(current),
      control: async () => {
        current = linked;
        return success(applied);
      },
    });
    await flow.run(intent, linked);
    await flow.submit({ statement });
    expect(sent.controls).toEqual([]);
    expect(flow.getSnapshot().step).toMatchObject({
      kind: "form",
      form: { fields: [{ name: "statement", value: statement }] },
    });
    await flow.submit({ statement });
    expect(sent.controls).toEqual([
      { ...initial, scope: { _tag: "project", sharedProjectId: "other" }, statement },
    ]);
  });
  it("keeps newly typed credentials out of account controls", async () => {
    const { flow, sent } = harness({ query: async () => overview() });
    await flow.run(intent, linked);
    await flow.submit({ statement: "Use password=fixture-value for tests." });
    expect(flow.getSnapshot().notice?.tone).toBe("error");
    await flow.run(
      { kind: "form", label: "Add memory", form: memoryForm({ kind: "new" }, linked) },
      linked,
    );
    await flow.submit({
      scope: "project:project-a",
      statement: "Use password=fixture-value for tests.",
    });
    expect(sent.controls).toEqual([]);
    expect(flow.getSnapshot().notice?.tone).toBe("error");
  });
  const proposed = staged(1, [
    decodeRequest({
      requestId: "proposed",
      environmentId: envA,
      proposer: { _tag: "thread-agent", threadId: "thread-a", driver: "claudeAgent" },
      command: initial,
      state: "pending",
      changedAt: 1,
    }),
  ]);
  function editIntent() {
    const row = buildPage(
      proposed,
      {
        environments: [access(envA)],
        projects: [projectOnA],
        destination: () => null,
        checks: new Map(),
        checkTimes: { overviewLoadedAt: checkedAt, checkedAt: new Map() },
        failed: new Map(),
        formatTime: DateTime.formatIso,
      },
      "memories",
      firstPages,
    ).attention.requests[0];
    if (row?.review?.intent.kind !== "form")
      throw new Error("Pending project memory has no edit form");
    return row.review.intent;
  }
  const decision = { _tag: "decide-control-request", requestId: "proposed", decision: "reject" };
  it("accepts the unedited request and never publishes an edit when another client already approved", async () => {
    const unchanged = harness({ query: async () => overview(proposed) });
    await unchanged.flow.run(editIntent(), proposed);
    await unchanged.flow.submit({ statement: initial.statement });
    expect(unchanged.sent.controls).toEqual([{ ...decision, decision: "accept" }]);
    const raced = harness({
      query: async () => overview(proposed),
      control: async () => success(receipt({ _tag: "rejected", reason: "stale-revision" })),
    });
    await raced.flow.run(editIntent(), proposed);
    await raced.flow.submit({ statement });
    expect(raced.sent.controls).toEqual([decision]);
    expect(raced.flow.getSnapshot().notice?.tone).toBe("error");
  });

  it("drops the edit if the account changes after rejecting a proposal", async () => {
    let current = true;
    const { flow, sent } = harness({
      query: async () => overview(proposed),
      isCurrent: () => current,
      control: async () => {
        current = false;
        return success(applied);
      },
    });
    await flow.run(editIntent(), proposed);
    await flow.submit({ statement });
    expect(sent.controls).toEqual([decision]);
    expect(flow.getSnapshot()).toMatchObject({ step: null, notice: null, pending: false });
  });

  it("replays a lost rejection, then keeps the edit after a failed save without rejecting again", async () => {
    const { flow, sent } = harness({
      query: async () => overview(proposed),
      control: async () => {
        switch (sent.controls.length) {
          case 1:
            throw new Error("Lost rejection");
          case 2:
            return success(receipt({ _tag: "replayed", originalRevision: 2 }));
          case 3:
            throw new Error("Lost save");
          default:
            return success(applied);
        }
      },
    });
    await flow.run(editIntent(), proposed);
    await flow.submit({ statement });
    expect(flow.getSnapshot().notice?.text).toBe("Lost rejection");
    await flow.submit({ statement });
    expect(flow.getSnapshot().notice?.text).toBe("Lost save");
    await flow.submit({ statement });
    expect(sent.controls).toEqual([
      decision,
      decision,
      { ...initial, statement },
      { ...initial, statement },
    ]);
  });
});
