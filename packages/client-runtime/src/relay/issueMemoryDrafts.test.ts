import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  type IssueMemoryDraftResult,
} from "@cocode/contracts";
import {
  AccountId,
  AccountRevision,
  SharedProjectId,
  type AccountOverview,
  type ControlReceipt,
  type DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import { describe, expect, it } from "@effect/vitest";
import { issueIdentityKey } from "../state/issues.ts";
import {
  canSaveDrafts,
  confirmRelinkTarget,
  createClosedDraftState,
  executeDraftSave,
  formatCoverageSummary,
  receiveDraftResult,
  resolveIssueProjectLinkSnapshot,
  setLinkProjectOption,
  startDraftRequest,
  syncDraftContext,
  updateDraftStatement,
  type IssueMemoryControlSendResult,
} from "./issueMemoryDrafts.ts";

const envId = EnvironmentId.make("env-1");
const projId = ProjectId.make("proj-1");
const sharedProjA = SharedProjectId.make("sp-a");
const sharedProjB = SharedProjectId.make("sp-b");
const accountA = AccountId.make("acct-a");
const accountB = AccountId.make("acct-b");

function makeOverview(options?: {
  readonly linkedTo?: SharedProjectId | null;
  readonly linkGeneration?: number;
  readonly batchControl?: boolean;
}): AccountOverview {
  const linkedTo = options?.linkedTo ?? null;
  return {
    accountId: accountA,
    revision: AccountRevision.make(3),
    controls: {
      capturePaused: false,
      changedAt: AccountRevision.make(1),
    },
    storage: {
      usedBytes: 0,
      limitBytes: 1_000_000,
    },
    environments: [
      {
        environmentId: envId,
        label: "MacBook",
        state: "bound",
        lastSeenAt: 1,
      },
    ],
    sharedProjects: [
      { sharedProjectId: sharedProjA, name: "Core", changedAt: AccountRevision.make(1) },
      { sharedProjectId: sharedProjB, name: "Mobile", changedAt: AccountRevision.make(1) },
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
              generation: options?.linkGeneration ?? 1,
              changedAt: AccountRevision.make(1),
            },
          ],
    pendingRequests: [],
    deletions: [],
    suppressions: [],
    workScopes: [],
    capabilities: options?.batchControl === false ? {} : { batchControl: true },
  } as unknown as AccountOverview;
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

    // Route switch to a different host resets the session and drops late reply from ghCom.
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

    // Account switch A -> B while loading drops late reply for account A.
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

    // Edit item 1 before saving; partial failure keeps item 1 WITH edit intact while removing item 0.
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

    // Opt-in link sends confirm-project-link before batch-control.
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

    // Relink change while drafts are open blocks save until explicit re-confirmation.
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
});
