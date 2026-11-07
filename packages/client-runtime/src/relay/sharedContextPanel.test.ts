import { EnvironmentId } from "@cocode/contracts";
import {
  AccountOverview,
  AccountQueryResult,
  ControlRequest,
  DistillOffer,
  SharedRecord,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Panel from "./sharedContextPanel.ts";
import { buildPage, type PageContext, type PageCursors } from "./sharedContextPage.ts";
import type { SharedContextAccountData } from "./sharedContextState.ts";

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
  nextImportGrants: null,
};
const firstPages: PageCursors = { recordsAfter: null, importsAfter: null };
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
  destinationTitle: () => null,
  checks: new Map(),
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
const decodeOffer = Schema.decodeSync(DistillOffer);
const decodeOverview = Schema.decodeSync(AccountOverview);
const decodeRecord = Schema.decodeSync(SharedRecord);
const decodeAccountResult = Schema.decodeSync(AccountQueryResult);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);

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
      text: "Requested: Delete shared history: Account archive.\n\n3 source units will be removed.\n\n\nThis does not delete local provider history.",
      confirm: {
        kind: "control",
        label: "Approve: Delete shared history: Account archive",
        command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
        destructive: true,
      },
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
  it("[control:sc-profile-client-exact-selection] does not silently enable another qualified model", () => {
    const offer = decodeOffer({
      driver: "pi",
      model: "local-test",
      enforced: [
        "exact-model",
        "no-tools",
        "no-mcp",
        "no-shell",
        "no-hooks",
        "temporary-workspace",
      ],
      bounds: {
        maxInputBytes: 65536,
        maxOutputBytes: 16384,
        timeoutMs: 120000,
        maxParallel: 1,
        maxInputsPerRun: 32,
      },
      qualification: { catalogEntry: "synthetic-test-only", evidenceDigest: "c".repeat(64) },
    });
    const checked = (accountId: string, model: string) =>
      decodeStatus({
        projectId: "checkout-a",
        localProjects: [],
        distillOffers: [{ ...offer, model }],
        availability: { kind: "active", accountId, mode: "current", lastSyncedRevision: 1 },
        link: { kind: "unlinked" },
        uploads: { pending: 0, rejected: 0, held: [] },
      });
    const status = (accountId: string, model: string) =>
      new Map([[environmentId, checked(accountId, model)]]);
    const withOffer = { ...context, checks: status("account-a", "local-test") };
    const first = buildPage(data, withOffer, "memories", firstPages).dayDream;
    expect(first).toMatchObject({
      enable: null,
      runNow: null,
      edit: { label: "Schedule and model" },
    });
    const twice = buildPage(
      data,
      {
        ...context,
        checks: new Map([
          [environmentId, checked("account-a", "local-test")],
          [EnvironmentId.make("env-b"), checked("account-a", "local-test")],
        ]),
      },
      "memories",
      firstPages,
    ).dayDream;
    expect(twice.offers).toEqual({
      kind: "available",
      count: 1,
      summary: "1 qualified model found.",
    });
    if (twice.edit.kind !== "form") throw new Error("Schedule and model is not a form");
    expect(twice.edit.form.fields[2]?.choices?.map((option) => option.label)).toEqual([
      "No model",
      "Pi · local-test",
    ]);
    const profile = {
      driver: offer.driver,
      model: offer.model,
      bounds: offer.bounds,
      qualification: offer.qualification,
    };
    const routine = (enabled: boolean) => ({
      ...data,
      overview: {
        ...overview,
        controls: {
          ...overview.controls,
          routine: { ...overview.controls.routine, enabled, profile },
        },
      },
    });
    const selected = routine(false);
    expect(buildPage(selected, withOffer, "memories", firstPages).dayDream).toMatchObject({
      enable: {
        kind: "control",
        command: {
          _tag: "set-routine",
          enabled: true,
          profile: { model: "local-test", qualification: offer.qualification },
        },
      },
      runNow: null,
    });
    const unavailable = buildPage(
      selected,
      { ...context, checks: status("account-a", "other-model") },
      "memories",
      firstPages,
    ).dayDream;
    expect(unavailable).toMatchObject({ enable: null, runNow: null });
    const otherAccount = buildPage(
      selected,
      { ...context, checks: status("account-b", "local-test") },
      "memories",
      firstPages,
    ).dayDream;
    expect(otherAccount).toMatchObject({ enable: null, offers: { kind: "none" } });
    expect(buildPage(routine(true), withOffer, "memories", firstPages).dayDream).toMatchObject({
      enable: null,
      disable: { kind: "control", command: { _tag: "set-routine", enabled: false } },
      runNow: { kind: "control", command: { _tag: "request-run-now", purpose: "day-dream" } },
    });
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
      "2 source units will be removed.\nThe shared project CoCode is removed. Its linked checkouts are unlinked, and their capture stops.\n\n\nThis does not delete local provider history.",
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
      label: "Choose work scope",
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
    expect(offPageRow.workScope.label).toBe("Work scope: selected task");
    expect(offPageRow.workScope.clear?.intent).toMatchObject({
      kind: "control",
      label: "Clear work selection",
      command: { _tag: "set-work-scope", expectedGeneration: 2, workScopeId: null },
    });
    expect(activeLink(linked).workScope).toMatchObject({
      label: "Work scope: automatic exact-branch matching",
      clear: null,
    });
    expect(activeLink({ ...offPage, records: snapshots }).workScope.label).toBe(
      "Work scope: work-b",
    );
    const action = {
      kind: "work-scope",
      label: "Choose work scope",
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
    const more = Panel.workScopePage(
      offPage,
      action,
      decodeAccountResult({ _tag: "work-scopes", link, scopes, next: "work-b" }),
    );
    expect(more).toMatchObject({
      _tag: "Success",
      success: { more: { kind: "work-scope", after: "work-b" } },
    });
    expect(form.fields[0]?.choices?.map((item) => item.label)).toEqual([
      "Automatic exact-branch matching",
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
});
