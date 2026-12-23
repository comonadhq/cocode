import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import { IssueTrackerKind, type IssueMemoryDraftResult } from "@cocode/contracts/issue";
import {
  AccountId,
  AccountOverview,
  AccountRevision,
  IdempotencyKey,
  SharedProjectId,
  type ControlReceipt,
  type DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import { describe, expect, it } from "@effect/vitest";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { issueIdentityKey } from "../state/issues.ts";
import { ManagedRelaySharedContextError } from "./managedRelay.ts";
import {
  canSaveDrafts,
  classifyControlError,
  confirmRelinkTarget,
  createClosedDraftState,
  executeDraftSave,
  formatCoverageSummary,
  getPendingSingleMemorySave,
  pendingSingleMemorySavesAtom,
  receiveDraftResult,
  resolveIssueProjectLinkSnapshot,
  selectSaveTarget,
  setLinkProjectOption,
  setPendingSingleMemorySave,
  startDraftRequest,
  syncDraftContext,
  toggleDraftSelected,
  updateDraftStatement,
  type IssueMemoryControlSendResult,
} from "./issueMemoryDrafts.ts";

const envId = EnvironmentId.make("env-1");
const projId = ProjectId.make("proj-1");
const sharedProjA = SharedProjectId.make("sp-a");
const sharedProjB = SharedProjectId.make("sp-b");
const accountA = AccountId.make("acct-a");
const accountB = AccountId.make("acct-b");

const decodeOverview = Schema.decodeSync(AccountOverview);

function makeOverview(options?: {
  readonly linkedTo?: SharedProjectId | null;
  readonly linkGeneration?: number;
  readonly batchControl?: boolean;
}): AccountOverview {
  const linkedTo = options?.linkedTo ?? null;
  return decodeOverview({
    accountId: accountA,
    revision: 3,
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
    environments: [
      {
        environmentId: envId,
        state: "bound",
        lastSyncedRevision: 1,
      },
    ],
    sharedProjects: [
      { sharedProjectId: sharedProjA, name: "Core", changedAt: 1 },
      { sharedProjectId: sharedProjB, name: "Mobile", changedAt: 1 },
    ],
    links:
      linkedTo === null
        ? []
        : [
            {
              environmentId: envId,
              localProjectId: projId,
              sharedProjectId: linkedTo,
              state: "active",
              captureEnabled: true,
              captureChangedAt: 1,
              generation: options?.linkGeneration ?? 1,
            },
          ],
    runs: [],
    pendingRequests: [],
    deletions: [],
    suppressions: [],
    reviewItems: 0,
    usage: { storedBytes: 0, limitBytes: 1_000_000, state: "ok" },
    capabilities: options?.batchControl === false ? {} : { batchControl: true },
  });
}

const sampleDrafts: IssueMemoryDraftResult = {
  _tag: "drafts",
  drafts: [
    { statement: "Export worker streams 500-row chunks.", certainty: "clear" },
    { statement: "Retry backoff starts at 2 seconds.", certainty: "uncertain" },
  ],
  coverage: {
    comments: { read: 4, older: true },
    events: true,
    linkedPullRequests: true,
    internalNotes: false,
    linkedThreads: 1,
    truncated: { keptBytes: 65_536, totalBytes: 150_000 },
  },
};

function receipt(outcome: ControlReceipt["outcome"]): IssueMemoryControlSendResult {
  return {
    _tag: "receipt",
    receipt: {
      actor: accountA,
      accountRevision: AccountRevision.make(4),
      outcome,
    },
  };
}

describe("issueMemoryDrafts coordinator", () => {
  it("[control:b02-issue-draft-identity] isolates multi-host and multi-tracker identities and drops stale replies on route or account switch", () => {
    const ghCom = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const ghEnt = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "git.acme.internal",
      scope: "acme/app",
      key: "42",
    });
    const gitlabSameHost = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("gitlab"),
      host: "git.acme.internal",
      scope: "acme/app",
      key: "42",
    });
    expect(new Set([ghCom, ghEnt, gitlabSameHost]).size).toBe(3);

    const link = resolveIssueProjectLinkSnapshot(makeOverview(), envId, projId);
    let state = startDraftRequest(createClosedDraftState(ghCom, accountA), {
      issueKey: ghCom,
      accountId: accountA,
      includeInternalNotes: false,
      link,
    });
    const tokenA = state.requestToken;

    state = syncDraftContext(state, { issueKey: ghEnt, accountId: accountA, link });
    expect(state.phase).toBe("closed");
    const afterStaleRoute = receiveDraftResult(state, {
      requestToken: tokenA,
      issueKey: ghCom,
      accountId: accountA,
      result: sampleDrafts,
      link,
    });
    expect(afterStaleRoute.phase).toBe("closed");
    expect(afterStaleRoute.items).toEqual([]);

    state = startDraftRequest(state, {
      issueKey: ghEnt,
      accountId: accountA,
      includeInternalNotes: false,
      link,
    });
    const tokenB = state.requestToken;
    state = syncDraftContext(state, { issueKey: ghEnt, accountId: accountB, link });
    const afterStaleAccount = receiveDraftResult(state, {
      requestToken: tokenB,
      issueKey: ghEnt,
      accountId: accountA,
      result: sampleDrafts,
      link,
    });
    expect(afterStaleAccount.phase).toBe("closed");
    expect(afterStaleAccount.items).toEqual([]);

    expect(formatCoverageSummary(sampleDrafts.coverage)).toBe(
      "Read 4 comments (older comments skipped) · 1 linked thread · trimmed to 64 KiB.",
    );
  });

  it("[control:b02-issue-save-recovery] supports unlinked save-once vs opt-in link, partial-save edit retention, relink re-confirmation, and legacy-relay fallback", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("jira"),
      host: "acme.atlassian.net",
      scope: "HELP",
      key: "HELP-7",
    });
    const unlinked = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: null }),
      envId,
      projId,
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: unlinked,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: unlinked,
    });
    expect(state.phase).toBe("ready");
    expect(state.target).toEqual({ _tag: "project", sharedProjectId: sharedProjA });
    expect(state.linkProject).toBe(false);

    const secondId = state.items[1]?.id ?? "";
    state = updateDraftStatement(state, secondId, "Retry backoff starts at 5 seconds (edited).");

    const sentSaveOnce: Array<DirectAccountControlCommand> = [];
    const partial = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: unlinked,
      sendControl: async (command) => {
        sentSaveOnce.push(command);
        return receipt({
          _tag: "batch",
          items: [
            { _tag: "applied", refs: [] },
            { _tag: "rejected", reason: "stale-revision" },
          ],
        });
      },
    });
    expect(sentSaveOnce).toHaveLength(1);
    expect(sentSaveOnce[0]?._tag).toBe("batch-control");
    expect(partial.savedCount).toBe(1);
    expect(partial.items).toHaveLength(1);
    expect(partial.items[0]?.statement).toBe("Retry backoff starts at 5 seconds (edited).");
    expect(partial.items[0]?.lastError).toContain("Retry");

    const withLink = setLinkProjectOption(partial, true, unlinked);
    expect(withLink.linkProject).toBe(true);
    const sentWithLink: Array<DirectAccountControlCommand> = [];
    const downgraded = await executeDraftSave({
      state: withLink,
      environmentId: envId,
      projectId: projId,
      link: unlinked,
      sendControl: async (command) => {
        sentWithLink.push(command);
        if (command._tag === "confirm-project-link") {
          return receipt({ _tag: "applied", refs: [] });
        }
        return { _tag: "error", message: "batch-unsupported", batchUnsupported: true };
      },
    });
    expect(sentWithLink.map((c) => c._tag)).toEqual(["confirm-project-link", "batch-control"]);
    expect(downgraded.linkProject).toBe(false);
    expect(downgraded.legacyRelay).toBe(true);
    expect(downgraded.items).toHaveLength(1);
    expect(downgraded.items[0]?.statement).toBe("Retry backoff starts at 5 seconds (edited).");

    const beforeRefresh = syncDraftContext(downgraded, {
      issueKey,
      accountId: accountA,
      link: unlinked,
    });
    expect(beforeRefresh.relinkPending).toBe(false);
    expect(canSaveDrafts(beforeRefresh)).toBe(true);

    const linkedLegacy = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: false }),
      envId,
      projId,
    );
    const afterRefresh = syncDraftContext(beforeRefresh, {
      issueKey,
      accountId: accountA,
      link: linkedLegacy,
    });
    expect(afterRefresh.relinkPending).toBe(false);
    expect(canSaveDrafts(afterRefresh)).toBe(true);

    const sentLegacy: Array<DirectAccountControlCommand> = [];
    const recovered = await executeDraftSave({
      state: afterRefresh,
      environmentId: envId,
      projectId: projId,
      link: linkedLegacy,
      sendControl: async (command) => {
        sentLegacy.push(command);
        return receipt({ _tag: "applied", refs: [] });
      },
    });
    expect(sentLegacy).toEqual([
      {
        _tag: "correct-memory",
        scope: { _tag: "project", sharedProjectId: sharedProjA },
        statement: "Retry backoff starts at 5 seconds (edited).",
        supersedes: null,
      },
    ]);
    expect(recovered.items).toEqual([]);
    expect(recovered.savedCount).toBe(2);
    expect(recovered.errorMessage).toBeNull();

    const linkedB = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjB, linkGeneration: 2 }),
      envId,
      projId,
    );
    const staleLinkState = syncDraftContext(partial, {
      issueKey,
      accountId: accountA,
      link: linkedB,
    });
    expect(staleLinkState.relinkPending).toBe(true);
    expect(canSaveDrafts(staleLinkState)).toBe(false);
    const confirmed = confirmRelinkTarget(staleLinkState, linkedB);
    expect(confirmed.relinkPending).toBe(false);
    expect(confirmed.target).toEqual({ _tag: "project", sharedProjectId: sharedProjB });
    expect(canSaveDrafts(confirmed)).toBe(true);
  });

  it("handles top-level batch rejection receipts without losing edits", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const linked = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1 }),
      envId,
      projId,
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: linked,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: linked,
    });
    state = updateDraftStatement(
      state,
      state.items[0]?.id ?? "",
      "Export worker streams 250-row chunks.",
    );

    const conflict = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: linked,
      sendControl: async () => receipt({ _tag: "rejected", reason: "idempotency-conflict" }),
    });
    expect(conflict.legacyRelay).toBe(false);
    expect(conflict.errorMessage).toContain("same request key");
    expect(conflict.items[0]?.statement).toBe("Export worker streams 250-row chunks.");

    const notEnabled = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: linked,
      sendControl: async () => receipt({ _tag: "rejected", reason: "not-enabled" }),
    });
    expect(notEnabled.legacyRelay).toBe(true);
    expect(notEnabled.errorMessage).toContain("does not support batch saves");
    expect(notEnabled.items[0]?.statement).toBe("Export worker streams 250-row chunks.");
  });

  it("preserves unresolved batches instead of falling back to individual saves after a relay downgrade", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const pendingMemoryBatch = {
      command: {
        _tag: "batch-control" as const,
        items: [
          {
            _tag: "correct-memory" as const,
            scope: { _tag: "project" as const, sharedProjectId: sharedProjA },
            statement: "Export worker streams 500-row chunks.",
            supersedes: null,
          },
        ],
      },
      ambiguous: true,
      unresolvedDowngrade: true,
    };

    const unresolvedHttpError = new ManagedRelaySharedContextError({
      operation: "control",
      failure: "unavailable",
      cause: new Error("HTTP 400"),
    });
    const unresolvedNotEnabledError = new ManagedRelaySharedContextError({
      operation: "control",
      failure: "unavailable",
      cause: new Error(
        "Batch control outcome is unresolved because this relay no longer supports batch controls.",
      ),
    });

    expect(
      classifyControlError(unresolvedHttpError, { pendingBatches: [pendingMemoryBatch] }),
    ).toMatchObject({
      _tag: "error",
      batchUnsupported: false,
      batchUnresolved: true,
    });
    expect(classifyControlError(unresolvedNotEnabledError)).toMatchObject({
      _tag: "error",
      batchUnsupported: false,
      batchUnresolved: true,
    });
    expect(classifyControlError(unresolvedHttpError, { pendingBatches: [] })).toMatchObject({
      _tag: "error",
      batchUnsupported: true,
      batchUnresolved: false,
    });

    const linkedBatch = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: true }),
      envId,
      projId,
      [],
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: linkedBatch,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: linkedBatch,
    });

    const afterDowngradeFailure = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: linkedBatch,
      sendControl: async () =>
        classifyControlError(unresolvedHttpError, { pendingBatches: [pendingMemoryBatch] }),
    });
    expect(afterDowngradeFailure.legacyRelay).toBe(false);
    expect(afterDowngradeFailure.unresolvedBatch).toBe(true);
    expect(afterDowngradeFailure.items).toHaveLength(2);

    const downgradedLink = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: false }),
      envId,
      projId,
      [pendingMemoryBatch],
    );
    const syncedDowngraded = syncDraftContext(afterDowngradeFailure, {
      issueKey,
      accountId: accountA,
      link: downgradedLink,
    });
    expect(syncedDowngraded.legacyRelay).toBe(false);
    expect(syncedDowngraded.unresolvedBatch).toBe(true);

    const singleFallbackAttempts: Array<DirectAccountControlCommand> = [];
    const blockedWhileDowngraded = await executeDraftSave({
      state: syncedDowngraded,
      environmentId: envId,
      projectId: projId,
      link: downgradedLink,
      sendControl: async (command) => {
        singleFallbackAttempts.push(command);
        return receipt({ _tag: "applied", refs: [] });
      },
    });
    expect(singleFallbackAttempts).toEqual([]);
    expect(blockedWhileDowngraded.legacyRelay).toBe(false);
    expect(blockedWhileDowngraded.unresolvedBatch).toBe(true);
    expect(blockedWhileDowngraded.items).toHaveLength(2);

    const upgradedLink = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: true }),
      envId,
      projId,
      [pendingMemoryBatch],
    );
    const retryAfterUpgrade: Array<DirectAccountControlCommand> = [];
    const settled = await executeDraftSave({
      state: blockedWhileDowngraded,
      environmentId: envId,
      projectId: projId,
      link: upgradedLink,
      sendControl: async (command) => {
        retryAfterUpgrade.push(command);
        return receipt({
          _tag: "batch",
          items: [
            { _tag: "replayed", originalRevision: AccountRevision.make(1) },
            { _tag: "replayed", originalRevision: AccountRevision.make(1) },
          ],
        });
      },
    });
    expect(retryAfterUpgrade.map((command) => command._tag)).toEqual(["batch-control"]);
    expect(settled.unresolvedBatch).toBe(false);
    expect(settled.items).toEqual([]);
    expect(settled.savedCount).toBe(2);
    expect(settled.errorMessage).toBeNull();
  });

  it("retains and replays the original batch payload before allowing modified draft saves", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const linkedBatch = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: true }),
      envId,
      projId,
      [],
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: linkedBatch,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: linkedBatch,
    });

    const sent: Array<DirectAccountControlCommand> = [];
    const afterLostReply = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: linkedBatch,
      sendControl: async (command) => {
        sent.push(command);
        return classifyControlError(
          new ManagedRelaySharedContextError({
            operation: "control",
            failure: "relay-unreachable",
            cause: new Error("socket closed"),
          }),
        );
      },
    });
    expect(afterLostReply.unresolvedBatch).toBe(true);
    expect(afterLostReply.legacyRelay).toBe(false);
    expect(canSaveDrafts(afterLostReply)).toBe(true);

    const firstId = afterLostReply.items[0]?.id ?? "";
    const secondId = afterLostReply.items[1]?.id ?? "";
    const attemptedEdit = selectSaveTarget(
      updateDraftStatement(
        toggleDraftSelected(afterLostReply, firstId),
        secondId,
        "Modified after lost reply.",
      ),
      { _tag: "personal" },
      linkedBatch,
    );
    expect(attemptedEdit.items[0]?.selected).toBe(true);
    expect(attemptedEdit.items[1]?.statement).toBe("Retry backoff starts at 2 seconds.");
    expect(attemptedEdit.target).toEqual({ _tag: "project", sharedProjectId: sharedProjA });

    const replayed: Array<DirectAccountControlCommand> = [];
    const settled = await executeDraftSave({
      state: {
        ...afterLostReply,
        items: afterLostReply.items.map((item) =>
          item.id === firstId ? { ...item, selected: false } : item,
        ),
        target: { _tag: "personal" },
      },
      environmentId: envId,
      projectId: projId,
      link: linkedBatch,
      sendControl: async (command) => {
        replayed.push(command);
        return receipt({
          _tag: "batch",
          items: [
            { _tag: "replayed", originalRevision: AccountRevision.make(1) },
            { _tag: "rejected", reason: "capacity" },
          ],
        });
      },
    });
    expect(replayed).toEqual(sent);
    expect(settled.unresolvedBatch).toBe(false);
    expect(settled.savedCount).toBe(1);
    expect(settled.items).toHaveLength(1);
    expect(settled.items[0]?.id).toBe(secondId);
    expect(settled.items[0]?.lastError).toContain("archive is full");

    const unlockedEdit = updateDraftStatement(settled, secondId, "Trimmed memory after reconcile.");
    expect(unlockedEdit.items[0]?.statement).toBe("Trimmed memory after reconcile.");
  });

  it("reconciles an external persisted memory batch before submitting a reopened draft session", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const persistedKey = IdempotencyKey.make("batch-key-1");
    const persistedBatch = {
      idempotencyKey: persistedKey,
      command: {
        _tag: "batch-control" as const,
        items: [
          {
            _tag: "correct-memory" as const,
            scope: { _tag: "project" as const, sharedProjectId: sharedProjA },
            statement: "Export worker streams 500-row chunks.",
            supersedes: null,
          },
        ],
      },
      ambiguous: true,
      unresolvedDowngrade: false,
    };
    const linkWithPersisted = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: true }),
      envId,
      projId,
      [persistedBatch],
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: linkWithPersisted,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: linkWithPersisted,
    });
    expect(state.unresolvedBatch).toBe(true);
    expect(toggleDraftSelected(state, state.items[0]?.id ?? "").items[0]?.selected).toBe(true);

    const calls: Array<{
      readonly command: DirectAccountControlCommand;
      readonly idempotencyKey?: IdempotencyKey;
    }> = [];
    const reconciled = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: linkWithPersisted,
      sendControl: async (command, options) => {
        calls.push({
          command,
          ...(options?.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: options.idempotencyKey }),
        });
        return receipt({
          _tag: "batch",
          items: [{ _tag: "replayed", originalRevision: AccountRevision.make(1) }],
        });
      },
    });
    expect(calls).toEqual([{ command: persistedBatch.command, idempotencyKey: persistedKey }]);
    expect(reconciled.unresolvedBatch).toBe(false);
    expect(reconciled.savedCount).toBe(1);
    expect(reconciled.items.map((item) => item.statement)).toEqual([
      "Retry backoff starts at 2 seconds.",
    ]);
    expect(reconciled.errorMessage).toBeNull();
  });

  it("retains and replays an ambiguous individual save on a legacy relay before allowing edits", async () => {
    const issueKey = issueIdentityKey(envId, {
      projectId: projId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "acme/app",
      key: "42",
    });
    const legacyLink = resolveIssueProjectLinkSnapshot(
      makeOverview({ linkedTo: sharedProjA, linkGeneration: 1, batchControl: false }),
      envId,
      projId,
      [],
    );
    let state = startDraftRequest(createClosedDraftState(issueKey, accountA), {
      issueKey,
      accountId: accountA,
      includeInternalNotes: false,
      link: legacyLink,
    });
    state = receiveDraftResult(state, {
      requestToken: state.requestToken,
      issueKey,
      accountId: accountA,
      result: sampleDrafts,
      link: legacyLink,
    });

    const sentFirst: Array<{
      readonly command: DirectAccountControlCommand;
      readonly idempotencyKey: IdempotencyKey | undefined;
    }> = [];
    const afterLostSingle = await executeDraftSave({
      state,
      environmentId: envId,
      projectId: projId,
      link: legacyLink,
      sendControl: async (command, options) => {
        sentFirst.push({ command, idempotencyKey: options?.idempotencyKey });
        if (sentFirst.length === 1) {
          return receipt({ _tag: "applied", refs: [] });
        }
        return classifyControlError(
          new ManagedRelaySharedContextError({
            operation: "control",
            failure: "relay-unreachable",
            cause: new Error("socket closed"),
          }),
        );
      },
    });
    expect(afterLostSingle.savedCount).toBe(1);
    expect(afterLostSingle.items).toHaveLength(1);
    expect(afterLostSingle.legacyRelay).toBe(true);
    expect(canSaveDrafts(afterLostSingle)).toBe(true);
    expect(sentFirst[1]?.idempotencyKey).toBeDefined();

    const remainingId = afterLostSingle.items[0]?.id ?? "";
    const attemptedEdit = selectSaveTarget(
      updateDraftStatement(
        toggleDraftSelected(afterLostSingle, remainingId),
        remainingId,
        "Edited before reconcile.",
      ),
      { _tag: "personal" },
      legacyLink,
    );
    expect(attemptedEdit.items[0]?.selected).toBe(true);
    expect(attemptedEdit.items[0]?.statement).toBe("Retry backoff starts at 2 seconds.");
    expect(attemptedEdit.target).toEqual({ _tag: "project", sharedProjectId: sharedProjA });

    const replayed: Array<{
      readonly command: DirectAccountControlCommand;
      readonly idempotencyKey: IdempotencyKey | undefined;
    }> = [];
    const settled = await executeDraftSave({
      state: {
        ...afterLostSingle,
        items: afterLostSingle.items.map((item) => ({
          ...item,
          statement: "Manually altered draft.",
        })),
        target: { _tag: "personal" },
      },
      environmentId: envId,
      projectId: projId,
      link: legacyLink,
      sendControl: async (command, options) => {
        replayed.push({ command, idempotencyKey: options?.idempotencyKey });
        return receipt({ _tag: "replayed", originalRevision: AccountRevision.make(2) });
      },
    });
    expect(replayed).toEqual([sentFirst[1]]);
    expect(replayed[0]?.idempotencyKey).toBe(sentFirst[1]?.idempotencyKey);
    expect(settled.items).toEqual([]);
    expect(settled.savedCount).toBe(2);
    expect(settled.errorMessage).toBeNull();
  });

  it("keeps pendingSingleMemorySavesAtom alive after all issue subscribers unmount and replays its idempotency key across sessions", async () => {
    const registry = AtomRegistry.make({ defaultIdleTTL: 0 });
    try {
      const relayA = "https://relay-a.example";
      const relayB = "https://relay-b.example";
      const pending = {
        command: {
          _tag: "correct-memory" as const,
          scope: { _tag: "project" as const, sharedProjectId: sharedProjA },
          statement: "Export worker streams 500-row chunks.",
          supersedes: null,
        },
        idempotencyKey: IdempotencyKey.make("single-key-1"),
      };
      const unsubscribe = registry.subscribe(pendingSingleMemorySavesAtom, () => {});
      setPendingSingleMemorySave(registry, accountA, relayA, pending);
      unsubscribe();
      await Promise.resolve();
      expect(pendingSingleMemorySavesAtom.keepAlive).toBe(true);
      const restored = getPendingSingleMemorySave(
        registry.get(pendingSingleMemorySavesAtom),
        accountA,
        relayA,
      );
      expect(restored).toEqual(pending);
      expect(
        getPendingSingleMemorySave(registry.get(pendingSingleMemorySavesAtom), accountB, relayA),
      ).toBeNull();
      expect(
        getPendingSingleMemorySave(registry.get(pendingSingleMemorySavesAtom), accountA, relayB),
      ).toBeNull();

      const reopenedLink = resolveIssueProjectLinkSnapshot(
        makeOverview({
          linkedTo: sharedProjA,
          linkGeneration: 1,
          batchControl: false,
        }),
        envId,
        projId,
        [],
        restored,
      );
      const issueKey = issueIdentityKey(envId, {
        projectId: projId,
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        scope: "comonad/cocode",
        key: "111",
      });
      let reopened = startDraftRequest(createClosedDraftState(issueKey, accountA), {
        issueKey,
        accountId: accountA,
        includeInternalNotes: false,
        link: reopenedLink,
      });
      reopened = receiveDraftResult(reopened, {
        requestToken: reopened.requestToken,
        issueKey,
        accountId: accountA,
        result: sampleDrafts,
        link: reopenedLink,
      });
      const replayed: Array<{
        readonly command: DirectAccountControlCommand;
        readonly idempotencyKey: IdempotencyKey | undefined;
      }> = [];
      await executeDraftSave({
        state: reopened,
        environmentId: envId,
        projectId: projId,
        link: reopenedLink,
        sendControl: async (command, options) => {
          replayed.push({ command, idempotencyKey: options?.idempotencyKey });
          return receipt({ _tag: "replayed", originalRevision: AccountRevision.make(3) });
        },
      });
      expect(replayed).toEqual([pending]);
    } finally {
      registry.dispose();
    }
  });
});
