import {
  AccountOverview,
  AccountQueryResult,
  ControlRequest,
  DistillOffer,
} from "@cocode/contracts/sharedContext";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { buildSections, previewResult, type PanelContext } from "./sharedContextPanel.ts";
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
    expect(previewResult(result, data, request).confirm).toMatchObject({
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
    expect(previewResult(changed, data, request).confirm).toBeNull();
    expect(previewResult(changed, data).confirm).toMatchObject({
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
    const first = buildSections(data, withOffer).find((section) => section.key === "routine");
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
    const current = buildSections(selected, withOffer).find((section) => section.key === "routine");
    expect(current?.actions.find((action) => action.label === "Enable day dream")).toMatchObject({
      kind: "control",
      command: {
        _tag: "set-routine",
        profile: { model: "local-test", qualification: offer.qualification },
      },
    });
    const unavailable = buildSections(selected, {
      ...context,
      offers: [{ ...offer, model: "other-model" }],
    }).find((section) => section.key === "routine");
    expect(unavailable?.actions.map((action) => action.label)).toEqual([
      "Schedule and model",
      "Run now",
    ]);
  });
});
