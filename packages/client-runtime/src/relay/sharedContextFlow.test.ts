import { EnvironmentId, ProjectId } from "@cocode/contracts";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  ControlRequest,
  DeletionScope,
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
import { AsyncResult, AtomRegistry } from "effect/reactivity";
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
} from "./sharedContextFlow.ts";
import { buildPage, type PageLists } from "./sharedContextPage.ts";
import { capacityForm } from "./sharedContextPanel.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeReceipt = Schema.decodeUnknownSync(ControlReceipt);
const decodeCommand = Schema.decodeSync(UserControlCommand);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeRequest = Schema.decodeSync(ControlRequest);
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
  const controls: UserControlCommand[] = [];
  const queries: AccountQuery[] = [];
  const statuses: Array<readonly [EnvironmentId, ProjectId]> = [];
  const removed: Array<readonly [EnvironmentId, AccountId]> = [];
  const flow = createFlow({
    isCurrent: answers.isCurrent ?? (() => true),
    now: () => checkedAt,
    control: (command) => {
      controls.push(command);
      return answers.control?.(command) ?? Promise.resolve(success(applied));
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
  return { flow, sent: { controls, queries, statuses, removed } };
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

describe("shared context flow", () => {
  it.each([
    {
      intent: { kind: "forget", label: "Forget", record },
      queries: [
        { _tag: "forget-preview", record },
        { _tag: "record", recordId: "record-a" },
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
            query._tag === "record"
              ? { _tag: "record", record: memory }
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
      { _tag: "record", recordId: "record-a" },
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
    const scope = Schema.decodeSync(DeletionScope)({
      _tag: "source-units",
      sourceUnitIds: ["unit-a"],
    });
    const { flow, sent } = harness({
      query: async (query) =>
        success(
          decodeResult(
            query._tag === "record"
              ? { _tag: "record", record: memory }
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
      { _tag: "record", recordId: "record-x" },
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
      overview: Schema.decodeSync(AccountOverview)({
        ...Schema.encodeSync(AccountOverview)(data.overview),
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
});
