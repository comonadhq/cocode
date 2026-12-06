import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@cocode/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ServerConfig,
  type ServerProvider,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";

const DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export function makeThreadListConfig(input: {
  readonly providers: ReadonlyArray<
    Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">
  >;
  readonly machine?: NonNullable<ServerConfig["environment"]["platform"]["machine"]>;
  readonly threadAutoSettleOptOut?: boolean;
  readonly snoozePresets?: ServerConfig["settings"]["snoozePresets"];
}): ServerConfig {
  return {
    environment: {
      environmentId: EnvironmentId.make("environment-test"),
      label: "Fixture",
      platform: { os: "linux", arch: "arm64", machine: input.machine ?? "laptop" },
      serverVersion: "0.0.0",
      capabilities: {
        repositoryIdentity: true,
        ...(input.threadAutoSettleOptOut === undefined
          ? {}
          : { threadAutoSettleOptOut: input.threadAutoSettleOptOut }),
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "cocode-fixture",
    },
    cwd: "/fixture",
    keybindingsConfigPath: "/fixture/keybindings.json",
    keybindings: [],
    issues: [],
    providers: input.providers.map((provider) => ({
      enabled: true,
      installed: true,
      status: "ready",
      version: null,
      auth: { status: "unknown" },
      checkedAt: IsoDateTime.make(DEFAULT_TIMESTAMP),
      models: [],
      slashCommands: [],
      skills: [],
      ...provider,
    })),
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/fixture/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...(input.snoozePresets === undefined ? {} : { snoozePresets: input.snoozePresets }),
    },
  };
}

export function makeRawThreadShell(
  input: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = input.id ?? ThreadId.make("thread-test");
  const providerInstanceId = input.providerInstanceId ?? ProviderInstanceId.make("codex");
  const now = DateTime.makeUnsafe(DEFAULT_TIMESTAMP);
  return {
    id,
    projectId: ProjectId.make("project-test"),
    title: "Thread",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "mobile",
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    ...input,
  };
}

export function makeThreadShellFixture(
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const environmentId = overrides.environmentId ?? EnvironmentId.make("environment-test");
  const raw = makeRawThreadShell({
    id: overrides.id,
    projectId: overrides.projectId,
    title: overrides.title,
    providerInstanceId: overrides.providerInstanceId,
    modelSelection: overrides.modelSelection,
    runtimeMode: overrides.runtimeMode,
    interactionMode: overrides.interactionMode,
    branch: overrides.branch,
    worktreePath: overrides.worktreePath,
  });
  return { ...presentThreadShell(environmentId, raw), ...overrides };
}
