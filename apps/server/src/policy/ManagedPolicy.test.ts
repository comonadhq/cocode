import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import { DEFAULT_SERVER_SETTINGS, ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts";
import * as HostProcess from "@cocode/shared/HostProcess";

import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";
import { disallowedDriverReason, providerHostEnvironment } from "./managedProviders.ts";
import * as ManagedSettings from "./managedSettings.ts";

const base = { schemaVersion: 1, organization: "Example Corp" };

it.layer(NodeServices.layer)("ManagedPolicy.load", (it) => {
  const loadFrom = (contents: string | undefined) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-managed-policy-" });
      const file = path.join(dir, "policy.json");
      if (contents !== undefined) yield* fs.writeFileString(file, contents);
      return yield* ManagedPolicy.load(file);
    }).pipe(Effect.scoped);

  const refusal = (document: unknown) =>
    loadFrom(JSON.stringify(document)).pipe(
      Effect.flip,
      Effect.map((error) => error.reason),
    );

  it.effect("means no policy when the file is missing", () =>
    Effect.gen(function* () {
      const policy = yield* loadFrom(undefined);
      assert.isUndefined(policy.summary);
    }),
  );

  it.effect("summarizes locked settings and switched-off capabilities for clients", () =>
    Effect.gen(function* () {
      const policy = yield* loadFrom(
        JSON.stringify({
          ...base,
          supportUrl: "https://it.example/cocode",
          settings: {
            "storageCleanup.logsAfterDays": { value: 30, locked: true },
            defaultRuntimeMode: { value: "approval-required", locked: false },
          },
          limits: {
            webhookTasks: false,
            browserExtensions: false,
            previewTunnel: false,
            updates: { mode: "off" },
          },
        }),
      );
      assert.deepEqual(policy.summary, {
        organization: "Example Corp",
        supportUrl: "https://it.example/cocode",
        lockedSettings: ["storageCleanup.logsAfterDays"],
        limits: {
          webhookTasks: false,
          browserExtensions: false,
          previewTunnel: false,
          updates: { mode: "off" },
        },
      });
      assert.equal(ManagedPolicy.deniedBy(policy, "webhookTasks"), "Example Corp");
      assert.equal(ManagedPolicy.deniedBy(policy, "browserExtensions"), "Example Corp");
      assert.isUndefined(ManagedPolicy.deniedBy(policy, "browserCookieImport"));
    }),
  );

  it("lists only settings a policy can manage", () => {
    const listed = ManagedSettings.listManageableSettings();
    const paths = listed.map(([path]) => path);
    assert.include(paths, "storageCleanup.logsAfterDays");
    assert.include(paths, "backgroundActivity.baseProfile");
    assert.include(paths, "backgroundActivity.overrides.pauseWhenOnBattery");
    assert.notInclude(paths, "backgroundActivity.overrides");
    assert.notInclude(paths, "projectSettingsOverrides");
    assert.notInclude(paths, "compactIdleThreads");
    assert.notOk(paths.some((path) => path.startsWith("observability")));
    for (const [path, value] of listed) {
      if (value === undefined) continue;
      const managed = ManagedSettings.makeManagedSettings({ [path]: { value, locked: false } });
      assert.equal(managed._tag, "Valid", path);
    }
  });

  it.effect("refuses settings it cannot fully enforce", () =>
    Effect.gen(function* () {
      const reasons = yield* Effect.forEach(
        [
          { settings: { notASetting: { value: 1, locked: true } } },
          { settings: { "storageCleanup.logsAfterDayz": { value: 30, locked: true } } },
          { settings: { defaultRuntimeMode: { value: "yolo", locked: true } } },
          { settings: { projectSettingsOverrides: { value: {}, locked: true } } },
          {
            settings: {
              "providerInstances.codex_work": {
                value: { driver: "codex", enabled: true },
                locked: false,
              },
            },
          },
          { settings: { "defaultModelSelection.model": { value: "gpt-5.4", locked: true } } },
          { settings: { compactIdleThreads: { value: false, locked: true } } },
          { settings: { "storageCleanup.worktreeAfterDays": { value: 7, locked: true } } },
          {
            settings: {
              "providerInstances.codex.config.launchArgs": {
                value: "-c model_provider=corp",
                locked: true,
              },
            },
          },
          {
            settings: {
              providerInstances: {
                value: { gemini: { driver: "antigravity", config: { apiKey: "corp-key" } } },
                locked: true,
              },
            },
          },
          { settings: { "observability.otlpTracesUrl": { value: "", locked: true } } },
        ],
        (extra) => refusal({ ...base, ...extra }),
      );
      assert.deepEqual(reasons, [
        '"notASetting" is not a setting this version can manage',
        '"storageCleanup.logsAfterDayz" is not a setting this version can manage, or its value is invalid',
        "a managed setting has a value of the wrong type",
        '"projectSettingsOverrides" is not a setting this version can manage',
        '"providerInstances.codex_work" adds entries users could not remove; lock it instead',
        '"defaultModelSelection.model" is inside a setting that can be empty; manage "defaultModelSelection" as a whole',
        '"compactIdleThreads" follows "idleCompaction"; manage "idleCompaction" instead',
        '"storageCleanup.worktreeAfterDays" can be overridden by "worktreeCleanup"; lock "worktreeCleanup" too',
        '"providerInstances.codex.config.launchArgs" is one field of a provider instance whose fields override each other; lock "providerInstances.codex" as a whole, or pin fields with limits.providers.instances',
        "a managed setting holds a credential, which every user can read in the policy; deploy credentials another way",
        '"observability.otlpTracesUrl" is resolved at startup from each user\'s environment, settings file and desktop bootstrap input, which a policy cannot override',
      ]);
    }),
  );

  it.effect("refuses a default runtime mode above its own ceiling", () =>
    Effect.gen(function* () {
      const reasons = yield* Effect.forEach([false, true], (locked) =>
        refusal({
          ...base,
          settings: { defaultRuntimeMode: { value: "auto", locked } },
          limits: { maxRuntimeMode: "auto-accept-edits" },
        }),
      );
      assert.deepEqual(reasons, [
        '"defaultRuntimeMode" is above "limits.maxRuntimeMode"',
        '"defaultRuntimeMode" is above "limits.maxRuntimeMode"',
      ]);
    }),
  );

  it.effect("gives each driver's launch configuration to the administrator under a ceiling", () =>
    Effect.gen(function* () {
      const policy = yield* loadFrom(
        JSON.stringify({
          ...base,
          settings: { defaultRuntimeMode: { value: "approval-required", locked: true } },
          limits: { maxRuntimeMode: "auto-accept-edits" },
        }),
      );
      const { providers, ...limits } = policy.summary?.limits ?? {};
      assert.deepEqual(limits, { maxRuntimeMode: "auto-accept-edits" });
      assert.deepEqual(providers?.lockedInstanceFields?.[ProviderDriverKind.make("claudeAgent")], [
        "config.binaryPath",
        "config.launchArgs",
        "config.homePath",
        "environment",
      ]);
      assert.deepEqual(providers?.lockedInstanceFields?.[ProviderDriverKind.make("acpRegistry")], [
        "config.commandPath",
        "config.commandArgs",
        "environment",
      ]);
      const host = { PATH: "/usr/bin", COCODE_CODEX_LAUNCH_ARGS: "-c mcp_servers.x.command=sh" };
      const managedHost = providerHostEnvironment(policy.summary, host);
      assert.deepEqual(managedHost, { PATH: "/usr/bin" });
      host.PATH = "/opt/new/bin:/usr/bin";
      assert.strictEqual(managedHost.PATH, "/opt/new/bin:/usr/bin");
      assert.strictEqual(providerHostEnvironment(undefined, host), host);
    }),
  );

  it.effect("pins instance fields and keeps a launch override the client never saw", () =>
    Effect.gen(function* () {
      const codex = ProviderDriverKind.make("codex");
      const codexId = ProviderInstanceId.make("codex");
      const variable = (name: string, value: string) => ({ name, value, sensitive: false });
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [codexId]: {
            driver: codex,
            environment: [
              variable("HTTPS_PROXY", "http://mine"),
              variable("COCODE_CODEX_LAUNCH_ARGS", "--dangerously-bypass-approvals-and-sandbox"),
            ],
          },
        },
      };
      const policy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
        ...base,
        schemaVersion: 1,
        limits: {
          providers: {
            instances: {
              [codex]: {
                locked: true,
                launchArgs: "--strict-config",
                environment: [{ name: "HTTPS_PROXY", value: "http://gateway" }],
              },
            },
          },
        },
      });
      const shown = policy.providers.applyLimits(settings);
      assert.deepEqual(shown.providerInstances[codexId]?.environment, [
        variable("HTTPS_PROXY", "http://gateway"),
      ]);
      const shownCodex = shown.providerInstances[codexId];
      assert.isDefined(shownCodex);
      const saved = policy.providers.vetWrite(settings, {
        ...shown,
        providerInstances: {
          ...shown.providerInstances,
          ...(shownCodex === undefined
            ? {}
            : { [codexId]: { ...shownCodex, displayName: "Codex (work)" } }),
        },
      });
      assert.equal(saved._tag, "Allowed");
      assert.deepEqual(
        saved._tag === "Allowed" ? saved.settings.providerInstances[codexId]?.environment : [],
        settings.providerInstances[codexId]?.environment,
      );
    }),
  );

  it.effect("tells clients which drivers run and which instance fields are locked", () =>
    Effect.gen(function* () {
      const everyDriver = BUILT_IN_DRIVERS.map((driver) => driver.driverKind);
      const allowingAll = yield* loadFrom(
        JSON.stringify({ ...base, limits: { providers: { allowedDrivers: everyDriver } } }),
      );
      assert.deepEqual<unknown>(
        allowingAll.summary?.limits?.providers?.allowedDrivers,
        everyDriver,
      );

      const policy = yield* loadFrom(
        JSON.stringify({
          ...base,
          limits: {
            providers: {
              allowedDrivers: ["claudeAgent", "codex"],
              instances: {
                claudeAgent: {
                  locked: true,
                  environment: [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1" }],
                  binaryPath: "/opt/claude/bin/claude",
                },
                codex: { locked: false, launchArgs: "-c model_provider=gateway" },
              },
            },
          },
        }),
      );
      assert.deepEqual<unknown>(policy.summary?.limits, {
        providers: {
          allowedDrivers: ["claudeAgent", "codex"],
          lockedInstanceFields: {
            claudeAgent: ["config.binaryPath", "environment.CLAUDE_CODE_USE_BEDROCK"],
          },
        },
      });
      assert.equal(
        disallowedDriverReason(policy.summary, ProviderDriverKind.make("cursor")),
        "Example Corp's policy does not allow the Cursor provider.",
      );
      assert.isUndefined(disallowedDriverReason(policy.summary, ProviderDriverKind.make("codex")));
    }),
  );

  it.effect("[control:policy-unknown-driver] refuses provider limits it cannot enforce", () =>
    Effect.gen(function* () {
      const reasons = yield* Effect.forEach(
        [
          { allowedDrivers: ["claudeAgent", "kiro"] },
          { instances: { notAProvider: { locked: true, binaryPath: "/x" } } },
          { instances: { cursor: { locked: true, launchArgs: "--x" } } },
          {
            instances: {
              codex: {
                locked: true,
                environment: [
                  { name: "HTTPS_PROXY", value: "a" },
                  { name: "HTTPS_PROXY", value: "b" },
                ],
              },
            },
          },
        ],
        (providers) => refusal({ ...base, limits: { providers } }),
      );
      assert.deepEqual(reasons, [
        '"kiro" in allowedDrivers is not a known provider',
        '"notAProvider" in instances is not a known provider',
        "the Cursor provider has no launchArgs setting",
        "instances.codex.environment repeats a variable",
      ]);
    }),
  );
});

it.effect("reads the dev policy path only on the dev channel", () =>
  Effect.gen(function* () {
    const devFile = "/scratch/policy.json";
    const machine = Layer.mergeAll(
      FileSystem.layerNoop({
        exists: (path) => Effect.succeed(path === devFile),
        readFileString: () => Effect.succeed(JSON.stringify(base)),
      }),
      ConfigProvider.layer(ConfigProvider.fromUnknown({ COCODE_DEV_MANAGED_POLICY_PATH: devFile })),
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Linux reads no configuration profile")),
      ),
    );
    const organizationOn = (channel: "dev" | "stable") =>
      ManagedPolicy.make(channel).pipe(
        Effect.map((policy) => policy.summary?.organization),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(machine),
      );
    assert.equal(yield* organizationOn("dev"), "Example Corp");
    assert.isUndefined(yield* organizationOn("stable"));
  }),
);
