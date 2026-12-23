import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  ControlRequest,
  SharedRecord,
} from "@cocode/contracts/sharedContext";
import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Panel from "./sharedContextPanel.ts";
import { buildPage, type PageContext, type PageLists } from "./sharedContextPage.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

const encodeOverview = Schema.encodeSync(AccountOverview);
const decodeControlRequest = Schema.decodeSync(ControlRequest);
const decodeReceipt = Schema.decodeSync(ControlReceipt);
const overview = Schema.decodeSync(AccountOverview)({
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
});
const data: SharedContextAccountData = {
  overview,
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
const environmentId = EnvironmentId.make("env-a");
const context: PageContext = {
  environments: [
    {
      environmentId,
      name: "MacBook Pro",
      connected: true,
      canWriteSettings: true,
      canReadFiles: true,
    },
  ],
  projects: [],
  destination: () => null,
  checks: new Map(),
  checkTimes: {
    overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:00:00.000Z"),
    checkedAt: new Map(),
  },
  failed: new Map(),
  formatTime: DateTime.formatIso,
};
const request = Schema.decodeSync(ControlRequest)({
  requestId: "request-a",
  proposer: { _tag: "routine", runId: "run-a" },
  environmentId: "env-a",
  command: {
    _tag: "delete-scope",
    scope: { _tag: "account-archive" },
    previewDigest: "a".repeat(64),
  },
  state: "pending",
  changedAt: 1,
});
const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeOverview = Schema.decodeSync(AccountOverview);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeAccountResult = Schema.decodeSync(AccountQueryResult);

describe("shared context account controls", () => {
  it("[control:sc-useronly-review-exact-request] approves only the requested deletion digest and keeps changed previews unconfirmed", () => {
    const pending = { ...data, overview: { ...overview, pendingRequests: [request] } };
    const row = buildPage(pending, context, "memories", firstPages).attention.requests[0];
    expect(row?.approve).toBeNull();
    const review = row?.review?.intent;
    if (review?.kind !== "query" || review.request === undefined)
      throw new Error("The deletion request has no fresh preview");
    expect(review.query).toEqual({ _tag: "deletion-preview", scope: { _tag: "account-archive" } });
    const result = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "account-archive" },
        unitCount: 3,
        derived: [],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(result, pending, review.request)).toEqual({
      title: "Delete this shared history?",
      text: "Requested: Delete shared history: Account archive.\n\n3 captured items will be removed.\nCapture, project links and sharing stay as they are, so new work uploads again. Pause capture and unlink projects to stop it.\n\nThis does not delete local provider history.",
      confirm: {
        kind: "control",
        label: "Approve: Delete shared history: Account archive",
        command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
        destructive: true,
      },
      lines: [],
    });
    const changed = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "account-archive" },
        unitCount: 4,
        derived: [],
        digest: "b".repeat(64),
      },
    });
    expect(Panel.previewResult(changed, pending, review.request).confirm).toBeNull();
    expect(Panel.previewResult(changed, pending).confirm).toMatchObject({
      kind: "control",
      command: { _tag: "delete-scope", previewDigest: "b".repeat(64) },
    });
  });
  it("counts what a delete or forget removes in plain words with plurals", () => {
    const routine = { _tag: "routine", runId: "run-a", claimEpoch: 1 } as const;
    const memory = decodeRecord({
      recordId: "memory-a",
      revision: 1,
      changedAt: 1,
      author: routine,
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Use pnpm.",
        basis: "owner-input",
        evidence: [],
      },
    });
    const snapshot = decodeRecord({
      recordId: "snapshot-a",
      revision: 1,
      changedAt: 1,
      author: routine,
      body: {
        _tag: "working-snapshot",
        workScope: {
          sharedProjectId: "project-a",
          workScopeId: "work-a",
          environmentId: "env-a",
          threadId: null,
          label: "Fix relay pool",
          branch: null,
        },
        summary: "Pool size raised.",
        covers: [],
        gaps: [],
        acceptedPlan: null,
      },
    });
    const loaded = {
      ...data,
      overview: decodeOverview({
        ...encodeOverview(overview),
        sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
      }),
      records: [memory, snapshot],
    };
    const deletion = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "record", recordId: "memory-a" },
        unitCount: 1,
        derived: [
          { record: { recordId: "memory-a", revision: 1 }, outcome: "invalidated" },
          { record: { recordId: "snapshot-a", revision: 1 }, outcome: "invalidated" },
          { record: { recordId: "unknown-a", revision: 1 }, outcome: "keeps-other-support" },
        ],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(deletion, loaded)).toMatchObject({
      title: "Delete this record?",
      text: [
        "Deletes this record and 1 captured copy that agents received.",
        "Use pnpm.: Deleted",
        "Work snapshot · CoCode: Deleted, no evidence left",
        "Related shared record: Kept, has other evidence",
        "",
        "This does not delete local provider history.",
      ].join("\n"),
    });
    const forget = decodeResult({
      _tag: "forget-preview",
      preview: {
        record: { recordId: "memory-a", revision: 1 },
        units: [{ sourceUnitId: "unit-a" }],
        collateral: [
          { record: { recordId: "snapshot-a", revision: 1 }, outcome: "remains-without-evidence" },
        ],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(forget, loaded).text).toBe(
      [
        "Use pnpm.",
        "Applies to: Personal",
        "",
        "This memory and 1 evidence item stop being used in briefs and day dream.",
        "Work snapshot · CoCode: Stays, with no evidence left",
      ].join("\n"),
    );
    const withoutEvidence = decodeResult({
      _tag: "forget-preview",
      preview: {
        record: { recordId: "memory-a", revision: 1 },
        units: [],
        collateral: [],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(withoutEvidence, loaded).text).toBe(
      [
        "Use pnpm.",
        "Applies to: Personal",
        "",
        "This memory stops being used in briefs and day dream.",
      ].join("\n"),
    );
  });

  it("states in the deletion preview of a shared project that the project goes and its checkouts unlink", () => {
    const named = {
      ...data,
      overview: decodeOverview({
        ...overview,
        sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
      }),
    };
    const preview = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "shared-project", sharedProjectId: "project-a" },
        unitCount: 2,
        derived: [],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(preview, named).text).toBe(
      "2 captured items will be removed.\nThe shared project CoCode is removed. Its linked checkouts are unlinked, and their capture stops.\n\nThis does not delete local provider history.",
    );
  });
  it("[control:sc-workscope-client-selection] offers bounded project choices for a checkout and preserves the selected link generation", () => {
    const current = decodeOverview({
      ...overview,
      sharedProjects: [{ sharedProjectId: "project-a", name: "Shared work", changedAt: 1 }],
      links: [
        {
          environmentId: "env-a",
          localProjectId: "checkout-a",
          sharedProjectId: "project-a",
          generation: 2,
          state: "active",
          captureEnabled: false,
          captureChangedAt: 1,
        },
      ],
    });
    const link = current.links[0];
    if (link === undefined) throw new Error("Current link fixture is missing");
    const snapshots = [
      { id: "work-a", project: "project-a" },
      { id: "work-b", project: "project-a" },
      { id: "other-work", project: "other-project" },
    ].map((item) =>
      decodeRecord({
        recordId: item.id,
        revision: 1,
        changedAt: 1,
        author: { _tag: "routine", runId: "synthetic-run", claimEpoch: 1 },
        body: {
          _tag: "working-snapshot",
          workScope: {
            workScopeId: item.id,
            sharedProjectId: item.project,
            environmentId: "env-a",
            threadId: null,
            branch: "main",
            label: item.id,
          },
          summary: item.id,
          covers: [],
          gaps: [],
          acceptedPlan: null,
        },
      }),
    );
    const linked = { ...data, overview: current, records: snapshots };
    const activeLink = (account: SharedContextAccountData) => {
      const row = buildPage(account, context, "plans", firstPages).projects.rows[0]?.links[0];
      if (row?.state !== "active") throw new Error("The active link row is missing");
      return row;
    };
    expect(activeLink(linked).workScope.choose.intent).toEqual({
      kind: "work-scope",
      label: "Choose topic",
      link,
      after: null,
    });
    const selectedOverview = decodeOverview({
      ...current,
      controls: {
        ...current.controls,
        workScopeSelections: [
          {
            environmentId: link.environmentId,
            localProjectId: link.localProjectId,
            sharedProjectId: link.sharedProjectId,
            linkGeneration: link.generation,
            workScopeId: "work-b",
            changedAt: 1,
          },
        ],
      },
    });
    const offPage = { ...linked, overview: selectedOverview, records: [] };
    const offPageRow = activeLink(offPage);
    expect(offPageRow.status.label).toBe("Capture off");
    expect(offPageRow.workScope.label).toBe("Topic: a chosen topic");
    expect(offPageRow.workScope.clear?.intent).toMatchObject({
      kind: "control",
      label: "Clear topic",
      command: { _tag: "set-work-scope", expectedGeneration: 2, workScopeId: null },
    });
    expect(activeLink(linked).workScope).toMatchObject({
      label: "Topic: automatic (matches branch)",
      clear: null,
    });
    expect(activeLink({ ...offPage, records: snapshots }).workScope.label).toBe("Topic: work-b");
    const action = {
      kind: "work-scope",
      label: "Choose topic",
      link,
      after: null,
    } satisfies Extract<Panel.PanelAction, { readonly kind: "work-scope" }>;
    expect(Panel.workScopeQuery(action)).toEqual({
      _tag: "work-scopes",
      environmentId: link.environmentId,
      localProjectId: link.localProjectId,
      expectedGeneration: 2,
      after: null,
      limit: 50,
    });
    const scopes = snapshots.flatMap((record) =>
      record.body._tag === "working-snapshot" &&
      record.body.workScope.sharedProjectId === link.sharedProjectId
        ? [record.body.workScope]
        : [],
    );
    const response = decodeAccountResult({ _tag: "work-scopes", link, scopes, next: null });
    const sourceOnly = Panel.workScopePage(offPage, action, response);
    expect(sourceOnly._tag).toBe("Success");
    if (sourceOnly._tag !== "Success") throw new Error("Source-only choices were rejected");
    const form = sourceOnly.success.form;
    const stale = decodeAccountResult({
      _tag: "work-scopes",
      link: { ...link, generation: 3 },
      scopes,
      next: null,
    });
    expect(Panel.workScopePage(offPage, action, stale)._tag).toBe("Failure");
    const foreign = snapshots.flatMap((record) =>
      record.body._tag === "working-snapshot" &&
      record.body.workScope.sharedProjectId !== link.sharedProjectId
        ? [record.body.workScope]
        : [],
    );
    expect(
      Panel.workScopePage(
        offPage,
        action,
        decodeAccountResult({ _tag: "work-scopes", link, scopes: foreign, next: null }),
      )._tag,
    ).toBe("Failure");
    const firstPage = Panel.workScopePage(
      offPage,
      action,
      decodeAccountResult({ _tag: "work-scopes", link, scopes, next: "work-b" }),
    );
    expect(firstPage).toMatchObject({
      _tag: "Success",
      success: {
        pages: [{ kind: "work-scope", label: "Next page of topics", after: "work-b" }],
      },
    });
    const [workA] = scopes;
    if (workA === undefined) throw new Error("The work-a scope is missing");
    const secondPage = Panel.workScopePage(
      offPage,
      { ...action, after: workA.workScopeId },
      decodeAccountResult({ _tag: "work-scopes", link, scopes: [workA], next: null }),
    );
    if (secondPage._tag !== "Success") throw new Error("The second page was rejected");
    expect(secondPage.success.pages).toEqual([
      { ...action, label: "First page of topics", after: null },
    ]);
    const kept = secondPage.success.form;
    expect(kept.fields[0]?.choices?.map((item) => item.label)).toEqual([
      "Automatic (matches branch)",
      "Current: a chosen topic",
      "work-a · main",
    ]);
    expect(Panel.initialValues(kept)).toEqual({ workScope: '"work-b"' });
    expect(Panel.buildControl(kept, { workScope: '"work-b"' })).toMatchObject({
      _tag: "Success",
      success: { _tag: "set-work-scope", workScopeId: "work-b" },
    });
    expect(form.fields[0]?.choices?.map((item) => item.label)).toEqual([
      "Automatic (matches branch)",
      "work-a · main",
      "work-b · main",
    ]);
    const selected = Panel.buildControl(form, { workScope: '"work-b"' });
    expect(selected).toMatchObject({
      _tag: "Success",
      success: {
        _tag: "set-work-scope",
        environmentId: "env-a",
        localProjectId: "checkout-a",
        expectedGeneration: 2,
        workScopeId: "work-b",
      },
    });
    expect(Panel.buildControl(form, { workScope: "null" })).toMatchObject({
      _tag: "Success",
      success: { _tag: "set-work-scope", workScopeId: null },
    });
    expect(Panel.buildControl(form, { workScope: '"other-work"' })._tag).toBe("Failure");
  });

  it("[control:sco-s3-reviewed-digest] binds fresh reviewedPreviewDigest on capable relays and blocks stale approvals on legacy relays", () => {
    const digestA = "a".repeat(64);
    const digestB = "b".repeat(64);
    const deleteRequest = decodeControlRequest({
      requestId: "req-del-1",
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
    const forgetRequest = decodeControlRequest({
      requestId: "req-forget-1",
      proposer: { _tag: "routine", runId: "run-a" },
      environmentId: "env-a",
      command: {
        _tag: "forget-memory",
        record: { recordId: "mem-1", revision: 1 },
        previewDigest: digestA,
      },
      state: "pending",
      changedAt: 1,
    });
    const freshDeleteB = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "shared-project", sharedProjectId: "project-a" },
        unitCount: 4,
        derived: [],
        digest: digestB,
      },
    });
    const freshDeleteA = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "shared-project", sharedProjectId: "project-a" },
        unitCount: 3,
        derived: [],
        digest: digestA,
      },
    });
    const freshForgetB = decodeResult({
      _tag: "forget-preview",
      preview: {
        record: { recordId: "mem-1", revision: 1 },
        units: [],
        collateral: [],
        digest: digestB,
      },
    });

    const capableData: SharedContextAccountData = {
      ...data,
      overview: {
        ...overview,
        capabilities: { reviewedPreviewDigest: true },
        pendingRequests: [deleteRequest, forgetRequest],
      },
    };
    const legacyData: SharedContextAccountData = {
      ...data,
      overview: {
        ...overview,
        pendingRequests: [deleteRequest, forgetRequest],
      },
    };

    // Capable relay: stale stored digest A + user reviewed fresh B -> approves with reviewedPreviewDigest: B.
    const capableDelete = Panel.previewResult(freshDeleteB, capableData, {
      ...deleteRequest,
      change: "Delete shared history: project-a",
    });
    expect(capableDelete.confirm).toEqual({
      kind: "control",
      label: "Approve: Delete shared history: project-a",
      command: { _tag: "decide-control-request", requestId: "req-del-1", decision: "accept" },
      destructive: true,
      reviewedPreviewDigest: digestB,
    });
    const capableForget = Panel.previewResult(freshForgetB, capableData, {
      ...forgetRequest,
      change: "Forget a memory",
    });
    expect(capableForget.confirm).toEqual({
      kind: "control",
      label: "Approve: Forget a memory",
      command: { _tag: "decide-control-request", requestId: "req-forget-1", decision: "accept" },
      destructive: true,
      reviewedPreviewDigest: digestB,
    });

    // Legacy relay: stale stored digest A != reviewed B -> blocks approval with disclosure, no reviewedPreviewDigest sent.
    const legacyStale = Panel.previewResult(freshDeleteB, legacyData, {
      ...deleteRequest,
      change: "Delete shared history: project-a",
    });
    expect(legacyStale.confirm).toBeNull();
    expect(legacyStale.text).toContain("this relay cannot approve it against the new preview");

    // Legacy relay: matching stored digest A === reviewed A -> allows approval without reviewedPreviewDigest.
    const legacyMatching = Panel.previewResult(freshDeleteA, legacyData, {
      ...deleteRequest,
      change: "Delete shared history: project-a",
    });
    expect(legacyMatching.confirm).toEqual({
      kind: "control",
      label: "Approve: Delete shared history: project-a",
      command: { _tag: "decide-control-request", requestId: "req-del-1", decision: "accept" },
      destructive: true,
    });
    expect(
      legacyMatching.confirm?.kind === "control"
        ? legacyMatching.confirm.reviewedPreviewDigest
        : "missing",
    ).toBeUndefined();
  });

  it("[control:b02-batch-panel] formats batch receipts, requires-reviewed-digest, not-enabled, and forget-batch-preview", () => {
    const digest = "d".repeat(64);
    expect(
      Panel.receiptMessage(
        decodeReceipt({
          actor: "account-a",
          accountRevision: 2,
          outcome: {
            _tag: "batch",
            items: [
              { _tag: "applied", refs: [{ _tag: "record", recordId: "r-1" }] },
              { _tag: "applied", refs: [{ _tag: "record", recordId: "r-2" }] },
            ],
          },
        }),
      ),
    ).toBe("Saved 2 items.");
    expect(
      Panel.receiptMessage(
        decodeReceipt({
          actor: "account-a",
          accountRevision: 2,
          outcome: {
            _tag: "batch",
            items: [
              { _tag: "applied", refs: [{ _tag: "record", recordId: "r-1" }] },
              { _tag: "rejected", reason: "stale-revision" },
            ],
          },
        }),
      ),
    ).toBe("Saved 1 of 2 items. 1 needed attention.");
    expect(
      Panel.receiptMessage(
        decodeReceipt({
          actor: "account-a",
          accountRevision: 2,
          outcome: {
            _tag: "batch",
            items: [{ _tag: "rejected", reason: "requires-reviewed-digest" }],
          },
        }),
      ),
    ).toBe("Review this request on its own before you approve it.");
    expect(
      Panel.receiptMessage(
        decodeReceipt({
          actor: "account-a",
          accountRevision: 2,
          outcome: { _tag: "rejected", reason: "not-enabled" },
        }),
        { _tag: "batch-control" },
      ),
    ).toBe("Batch actions are not available on this relay yet. Use single-item actions instead.");

    const memoryA = decodeRecord({
      recordId: "mem-a",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "First selected memory",
        basis: "owner-input",
        evidence: [],
      },
    });
    const memoryB = decodeRecord({
      recordId: "mem-b",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Second selected memory",
        basis: "owner-input",
        evidence: [],
      },
    });
    const collateral = decodeRecord({
      recordId: "mem-c",
      revision: 1,
      changedAt: 1,
      author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
      body: {
        _tag: "memory",
        scope: { _tag: "personal" },
        claim: "Collateral memory",
        basis: "owner-input",
        evidence: [],
      },
    });
    const preview = Panel.previewResult(
      decodeResult({
        _tag: "forget-batch-preview",
        preview: {
          records: [
            { recordId: "mem-a", revision: 1 },
            { recordId: "mem-b", revision: 1 },
          ],
          units: [{ sourceUnitId: "src-1" }],
          collateral: [
            { record: { recordId: "mem-c", revision: 1 }, outcome: "remains-without-evidence" },
          ],
          digest,
        },
      }),
      { ...data, records: [memoryA, memoryB, collateral] },
    );
    expect(preview.title).toBe("Forget 2 memories?");
    expect(preview.text).toContain("First selected memory");
    expect(preview.text).toContain("Second selected memory");
    expect(preview.text).toContain("1 evidence item");
    expect(preview.text).toContain("Collateral memory: Stays, with no evidence left");
    expect(preview.confirm).toEqual({
      kind: "control",
      label: "Forget 2 memories",
      command: {
        _tag: "batch-control",
        items: [
          {
            _tag: "forget-memories",
            records: [
              { recordId: "mem-a", revision: 1 },
              { recordId: "mem-b", revision: 1 },
            ],
            previewDigest: digest,
          },
        ],
      },
      destructive: true,
    });
  });
});
