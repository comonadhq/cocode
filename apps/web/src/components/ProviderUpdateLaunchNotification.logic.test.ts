import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  describeUpdateEverything,
  collectUpdateEverythingResult,
} from "./sidebar/updateEverything.logic";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@cocode/contracts";

import {
  getProviderUpdateRunToastView,
  getProviderUpdateRunOutcome,
  getProviderUpdateSidebarPillView,
  isProviderUpdateCandidate,
  isProviderSettingsUpdateCandidate,
} from "./ProviderUpdateLaunchNotification.logic";

const checkedAt = "2026-04-23T10:00:00.000Z";
const sessionStartedAt = "2026-04-23T09:59:00.000Z";
const laterCheckedAt = "2026-04-23T10:01:00.000Z";

const driver = (value: string) => ProviderDriverKind.make(value);
const instanceId = (value: string) => ProviderInstanceId.make(value);

function provider(input: {
  readonly driver: ReturnType<typeof ProviderDriverKind.make>;
  readonly instanceId?: ReturnType<typeof ProviderInstanceId.make>;
  readonly enabled?: boolean;
  readonly version?: string | null;
  readonly latestVersion?: string | null;
  readonly canUpdate?: boolean;
  readonly updateCommand?: string | null;
  readonly updateState?: ServerProvider["updateState"];
  readonly advisoryStatus?: NonNullable<ServerProvider["versionAdvisory"]>["status"];
}): ServerProvider {
  const result: ServerProvider = {
    instanceId: input.instanceId ?? instanceId(String(input.driver)),
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: true,
    version: input.version ?? "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: input.advisoryStatus ?? "behind_latest",
      currentVersion: input.version ?? "1.0.0",
      latestVersion: "latestVersion" in input ? input.latestVersion : "1.1.0",
      updateCommand: "updateCommand" in input ? input.updateCommand : "npm install -g provider",
      canUpdate: input.canUpdate ?? true,
      checkedAt,
      message: "Update available.",
    },
  };

  if (input.updateState) {
    return { ...result, updateState: input.updateState };
  }

  return result;
}

describe("provider update launch notification logic", () => {
  it("shows a newer success before falling back to an older failure", () => {
    const providers = [
      provider({
        driver: driver("claudeAgent"),
        updateState: {
          status: "failed",
          startedAt: checkedAt,
          finishedAt: checkedAt,
          message: "Update command exited with code 1.",
          output: null,
        },
      }),
      provider({
        driver: driver("codex"),
        version: "1.2.0",
        latestVersion: "1.2.0",
        advisoryStatus: "current",
        updateState: {
          status: "succeeded",
          startedAt: laterCheckedAt,
          finishedAt: laterCheckedAt,
          message: "Provider updated.",
          output: null,
        },
      }),
    ] satisfies ReadonlyArray<ServerProvider>;

    const successView = getProviderUpdateSidebarPillView(providers, {
      visibleAfterIso: sessionStartedAt,
    });
    expect(successView).toMatchObject({
      key: "succeeded:codex:2026-04-23T10:01:00.000Z:Provider updated.",
      tone: "success",
      title: "Codex updated: v1.2.0",
    });

    const failureView = getProviderUpdateSidebarPillView(providers, {
      visibleAfterIso: sessionStartedAt,
      dismissedKeys: new Set(["succeeded:codex:2026-04-23T10:01:00.000Z:Provider updated."]),
    });
    expect(failureView).toMatchObject({
      key: "failed:claudeAgent:2026-04-23T10:00:00.000Z:Update command exited with code 1.",
      tone: "error",
      title: "Claude v1.1.0 update failed",
    });
  });
});

it("does not offer incompatible latest versions and restores suggestions after policy relaxation", () => {
  const installed = provider({ driver: driver("codex") });
  for (const latestVersionStatus of ["broken", "unsupported", "supported", "unknown"] as const) {
    const snapshot: ServerProvider = {
      ...installed,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus,
        message: null,
        recommendedRange: null,
        recommendedVersion: null,
      },
    };
    const expected = latestVersionStatus === "supported" || latestVersionStatus === "unknown";
    expect(isProviderUpdateCandidate(snapshot)).toBe(expected);
    expect(isProviderSettingsUpdateCandidate(snapshot)).toBe(expected);
  }
});

it("[control:sync-fix-53973] counts each updated driver once and retains the row for each machine", () => {
  const installed = provider({
    driver: driver("codex"),
    version: "1.2.0",
    latestVersion: "1.2.0",
    advisoryStatus: "current",
    updateState: {
      status: "succeeded",
      startedAt: checkedAt,
      finishedAt: laterCheckedAt,
      message: "Updated",
      output: null,
    },
  });
  const runs = ["Local", "Remote"].map((machineLabel) => ({
    environmentId: EnvironmentId.make(machineLabel),
    machineLabel,
    driver: installed.driver,
    instanceId: installed.instanceId,
    result: AsyncResult.success({ providers: [installed] }),
  }));
  expect(getProviderUpdateRunToastView(runs)).toEqual({
    type: "success",
    title: "Provider updated",
    description: "New sessions will use the updated provider.",
  });
  const outcomes = runs.map(getProviderUpdateRunOutcome);
  expect(
    collectUpdateEverythingResult({
      localVersion: null,
      localFailures: [],
      servers: [],
      providers: [...outcomes, { status: "failed", line: "Other machine failed" }],
    }),
  ).toEqual({
    localVersion: null,
    updatedServers: 0,
    updatedProviders: 1,
    failures: ["Other machine failed"],
    restarting: [],
  });
  const plan = {
    localVersion: null,
    localMachines: [],
    servers: [],
    skipped: [],
    providerMachines: runs.map((run) => ({
      environmentId: run.environmentId,
      label: run.machineLabel,
      candidates: [{ driver: run.driver }],
    })),
  };
  const view = describeUpdateEverything(plan);
  expect([
    view.summary,
    view.providerCount,
    view.rows.map((row) => [row.label, row.providers]),
  ]).toEqual([
    "Update 1 provider on 2 machines",
    1,
    [
      ["Local", ["Codex"]],
      ["Remote", ["Codex"]],
    ],
  ]);
  expect(describeUpdateEverything({ ...plan, localVersion: "1.0.0" }).summary).toBe(
    "Update this app and 1 provider",
  );
});
