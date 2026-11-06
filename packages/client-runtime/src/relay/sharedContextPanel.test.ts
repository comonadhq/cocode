import {
  AccountOverview,
  AccountQueryResult,
  ControlRequest,
  DistillOffer,
  SharedRecord,
} from "@cocode/contracts/sharedContext";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Panel from "./sharedContextPanel.ts";
import type { PanelContext } from "./sharedContextPanel.ts";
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
const context: PanelContext = { environments: [], projects: [], exposures: [], offers: [] };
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

describe("shared context account controls", () => {
  it("[control:sc-useronly-review-exact-request] approves only the requested deletion digest and keeps changed previews unconfirmed", () => {
    const result = decodeResult({
      _tag: "deletion-preview",
      preview: {
        scope: { _tag: "account-archive" },
        unitCount: 3,
        derived: [],
        digest: "a".repeat(64),
      },
    });
    expect(Panel.previewResult(result, data, request).confirm).toMatchObject({
      kind: "control",
      command: { _tag: "decide-control-request", requestId: "request-a", decision: "accept" },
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
    expect(Panel.previewResult(changed, data, request).confirm).toBeNull();
    expect(Panel.previewResult(changed, data).confirm).toMatchObject({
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
    const withOffer = { ...context, offers: [offer] };
    const first = Panel.buildSections(data, withOffer).find((section) => section.key === "routine");
    expect(first?.actions.map((action) => action.label)).toEqual(["Schedule and model", "Run now"]);
    const selected = {
      ...data,
      overview: {
        ...overview,
        controls: {
          ...overview.controls,
          routine: {
            ...overview.controls.routine,
            profile: {
              driver: offer.driver,
              model: offer.model,
              bounds: offer.bounds,
              qualification: offer.qualification,
            },
          },
        },
      },
    };
    const current = Panel.buildSections(selected, withOffer).find(
      (section) => section.key === "routine",
    );
    expect(current?.actions.find((action) => action.label === "Enable day dream")).toMatchObject({
      kind: "control",
      command: {
        _tag: "set-routine",
        profile: { model: "local-test", qualification: offer.qualification },
      },
    });
    const unavailable = Panel.buildSections(selected, {
      ...context,
      offers: [{ ...offer, model: "other-model" }],
    }).find((section) => section.key === "routine");
    expect(unavailable?.actions.map((action) => action.label)).toEqual([
      "Schedule and model",
      "Run now",
    ]);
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
    const rows = Panel.buildSections(linked, context).find(
      (section) => section.key === "projects",
    )?.rows;
    const row = rows?.find((item) => item.actions.some((action) => action.kind === "work-scope"));
    expect(row?.actions.find((action) => action.kind === "work-scope")).toEqual({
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
    const offPageRows = Panel.buildSections(offPage, context).find(
      (section) => section.key === "projects",
    )?.rows;
    const offPageRow = offPageRows?.find((item) =>
      item.actions.some((action) => action.kind === "work-scope"),
    );
    expect(offPageRow?.detail).toBe("Capture off\nSelected task");
    expect(
      offPageRow?.actions.find((action) => action.label === "Clear work selection"),
    ).toMatchObject({
      kind: "control",
      command: { _tag: "set-work-scope", expectedGeneration: 2, workScopeId: null },
    });
    const visibleRows = Panel.buildSections({ ...offPage, records: snapshots }, context).find(
      (section) => section.key === "projects",
    )?.rows;
    expect(
      visibleRows?.find((item) => item.actions.some((action) => action.kind === "work-scope"))
        ?.detail,
    ).toBe("Capture off\nSelected work: work-b");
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
