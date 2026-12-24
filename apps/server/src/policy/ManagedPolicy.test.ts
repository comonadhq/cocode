import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import {
  ManagedPolicyLimits,
  ManagedProviderInstance,
  ManagedProviderLimits,
  ManagedUpdatesPolicy,
} from "@cocode/contracts/managedPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, ServerSettings } from "@cocode/contracts/settings";
import * as HostProcess from "@cocode/shared/HostProcess";
import { ManagedPolicyFileError } from "@cocode/shared/managedPolicyFile";

import { BUILT_IN_DRIVERS } from "../provider/builtInDrivers.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";
import { disallowedDriverReason, providerHostEnvironment } from "./managedProviders.ts";
import { listManageableSettings } from "./managedSettings.ts";

const base = { schemaVersion: 1, organization: "Example Corp" };

const layerPolicy = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer);

it.layer(layerPolicy)("ManagedPolicy.load", (it) => {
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
            // Removed since; locked off, they carry over as limits.
            linkedEnvironmentsEnabled: { value: false, locked: true },
            mcpGatewayEnabled: { value: false, locked: true },
            // Removed since; locked off, it carries over as a locked empty list.
            simlockDeviceHostsEnabled: { value: false, locked: true },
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
        lockedSettings: ["storageCleanup.logsAfterDays", "simlockDeviceHosts"],
        limits: {
          webhookTasks: false,
          browserExtensions: false,
          previewTunnel: false,
          linkedEnvironments: false,
          mcpGateway: false,
          updates: { mode: "off" },
        },
      });
      assert.equal(ManagedPolicy.deniedBy(policy, "webhookTasks"), "Example Corp");
      assert.equal(ManagedPolicy.deniedBy(policy, "browserExtensions"), "Example Corp");
      assert.isUndefined(ManagedPolicy.deniedBy(policy, "browserCookieImport"));
    }),
  );

  it.effect("keeps new speech providers locked by a policy written before they existed", () =>
    Effect.gen(function* () {
      const policy = yield* loadFrom(
        JSON.stringify({
          schemaVersion: 1,
          organization: "Example Corp",
          settings: {
            cloudSpeechCredentials: {
              value: { openai: "", xai: "", openrouter: "" },
              locked: true,
            },
          },
        }),
      );
      const saved = {
        ...DEFAULT_SERVER_SETTINGS,
        cloudSpeechCredentials: {
          ...DEFAULT_SERVER_SETTINGS.cloudSpeechCredentials,
          elevenlabs: "saved",
        },
      };
      const effective = policy.settings.applyLocks(saved);
      assert.equal(effective.cloudSpeechCredentials.elevenlabs, "");
      assert.deepEqual(
        policy.settings.vetWrite(effective, saved, {
          cloudSpeechCredentials: { elevenlabs: "saved" },
        }),
        { _tag: "Locked", path: "cloudSpeechCredentials" },
      );
    }),
  );

  it.effect("loads a locked list whose items were written before a field existed", () =>
    Effect.gen(function* () {
      const host = { id: "mac-1", label: "Mac 1", target: "ci@mac-1" };
      const policy = yield* loadFrom(
        JSON.stringify({
          schemaVersion: 1,
          organization: "Example Corp",
          // Device hosts had no `kind` before Expo hosts.
          settings: { deviceHosts: { value: [host], locked: true } },
        }),
      );
      const effective = policy.settings.applyLocks(DEFAULT_SERVER_SETTINGS);
      assert.deepEqual(effective.deviceHosts, [{ kind: "ssh", ...host }]);
      // A client that sends the locked value back is not refused.
      assert.equal(
        policy.settings.vetWrite(DEFAULT_SERVER_SETTINGS, effective, {
          deviceHosts: effective.deviceHosts,
        })._tag,
        "Allowed",
      );
    }),
  );

  it.effect(
    "migrates a locked linkedEnvironmentsEnabled setting to limits.linkedEnvironments",
    () =>
      Effect.gen(function* () {
        const policy = yield* loadFrom(
          JSON.stringify({
            ...base,
            settings: { linkedEnvironmentsEnabled: { value: false, locked: true } },
          }),
        );
        assert.deepEqual(policy.summary?.limits, { linkedEnvironments: false });
        assert.equal(ManagedPolicy.deniedBy(policy, "linkedEnvironments"), "Example Corp");
      }),
  );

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

  it.effect.each([
    {
      name: "a locked Claude home variable",
      driver: "claudeAgent",
      pin: { environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/opt/claude-home" }] },
      config: { homePath: "/home/me/.other-claude" },
      locked: ["config.homePath", "environment.CLAUDE_CONFIG_DIR"],
    },
    {
      name: "a locked Codex home variable",
      driver: "codex",
      pin: { environment: [{ name: "CODEX_HOME", value: "/opt/codex-home" }] },
      config: { homePath: "/home/me/.codex-b", shadowHomePath: "/home/me/.codex-c" },
      locked: [
        "config.homePath",
        "config.setupMode",
        "config.shadowHomePath",
        "environment.CODEX_HOME",
      ],
    },
    {
      name: "a locked OpenCode binary",
      driver: "opencode",
      pin: { binaryPath: "/opt/opencode" },
      config: { serverUrl: "http://127.0.0.1:4096" },
      locked: ["config.binaryPath", "config.serverUrl"],
    },
  ])("$name also owns the settings that bypass it", ({ driver, pin, config, locked }) =>
    Effect.gen(function* () {
      const kind = ProviderDriverKind.make(driver);
      const instanceId = ProviderInstanceId.make(driver);
      const policy = yield* loadFrom(
        JSON.stringify({
          ...base,
          limits: { providers: { instances: { [driver]: { locked: true, ...pin } } } },
        }),
      );
      assert.sameMembers(
        [...(policy.summary?.limits?.providers?.lockedInstanceFields?.[kind] ?? [])],
        locked,
      );
      const effective = policy.providers.applyLimits({
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { [instanceId]: { driver: kind, config } },
      }).providerInstances[instanceId]?.config;
      for (const value of Object.values(config)) {
        assert.notInclude(JSON.stringify(effective), value);
      }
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
        "Example Corp's policy does not allow the Grok Build provider.",
      );
      assert.isUndefined(disallowedDriverReason(policy.summary, ProviderDriverKind.make("codex")));
    }),
  );

  it.effect("clears disallowed speech cleanup model selections under allowedDrivers", () =>
    Effect.gen(function* () {
      const policy = yield* loadFrom(
        JSON.stringify({
          schemaVersion: 1,
          organization: "Example Corp",
          limits: { providers: { allowedDrivers: ["codex"] } },
        }),
      );
      const allowed = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };
      assert.isNull(
        policy.providers.applyLimits({
          ...DEFAULT_SERVER_SETTINGS,
          speechPostProcessingModelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-4-5",
          },
        }).speechPostProcessingModelSelection,
      );
      assert.deepEqual(
        policy.providers.applyLimits({
          ...DEFAULT_SERVER_SETTINGS,
          speechPostProcessingModelSelection: allowed,
        }).speechPostProcessingModelSelection,
        allowed,
      );
    }),
  );

  it.effect("[control:policy-unknown-driver] refuses provider limits it cannot enforce", () =>
    Effect.gen(function* () {
      const reasons = yield* Effect.forEach(
        [
          { allowedDrivers: ["claudeAgent", "unknownProvider"] },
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
        '"unknownProvider" in allowedDrivers is not a known provider',
        '"notAProvider" in instances is not a known provider',
        "the Grok Build provider has no launchArgs setting",
        "instances.codex.environment repeats a variable",
      ]);
    }),
  );

  // Shipped release fixtures (v*.json, frozen per docs/operations/03_release.md) must stay
  // loadable via migrations in ManagedPolicy instead of deleting or editing keys.
  it.effect("loads and enforces every committed policy compatibility fixture", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const decodeSettings = Schema.decodeUnknownEffect(ServerSettings);
      const fixturesDir = path.join(import.meta.dirname, "fixtures");
      const files = (yield* fs.readDirectory(fixturesDir))
        .filter((name) => name.endsWith(".json"))
        .toSorted();
      assert.isNotEmpty(files);
      for (const name of files) {
        const policy = yield* ManagedPolicy.load(path.join(fixturesDir, name)).pipe(
          Effect.mapError(
            (error) =>
              new ManagedPolicyFileError({
                path: error.path,
                reason:
                  `${error.reason} (fixture "${name}"; keep shipped policies loadable via a migration ` +
                  "in ManagedPolicy instead of removing keys from shipped fixtures)",
                cause: error,
              }),
          ),
        );
        assert.isDefined(policy.document, `${name} should decode a policy document`);
        const withDefaults = yield* decodeSettings(policy.settings.withDefaults({}));
        const locked = policy.settings.applyLocks(withDefaults);
        assert.equal(
          policy.settings.vetWrite(withDefaults, locked, locked)._tag,
          "Allowed",
          `${name} should allow clients echoing locked settings`,
        );
        const effective = policy.providers.applyLimits(locked);
        assert.equal(
          policy.providers.vetWrite(locked, effective)._tag,
          "Allowed",
          `${name} should allow clients echoing pinned provider limits`,
        );
      }
    }),
  );

  it.effect(
    "covers every manageable setting, limit, and driver in the current policy baseline",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const baselinePath = path.join(import.meta.dirname, "fixtures", "current.json");
        const policy = yield* ManagedPolicy.load(baselinePath);
        const document = policy.document;
        assert.isDefined(document);
        const settings = document.settings ?? {};
        const limits = document.limits ?? {};
        const updates = limits.updates ?? {};
        const providers = limits.providers ?? {};
        const allowedDrivers = new Set<ProviderDriverKind>(providers.allowedDrivers ?? []);
        const instances = providers.instances ?? {};

        const manageableTopLevelKeys = [
          ...new Set(
            listManageableSettings().flatMap(([settingPath]) => {
              const [head] = settingPath.split(".");
              return head === undefined ? [] : [head];
            }),
          ),
        ].toSorted();
        const missingSettings = manageableTopLevelKeys.filter((key) => !(key in settings));
        assert.deepEqual(
          missingSettings,
          [],
          "Add newly manageable settings to apps/server/src/policy/fixtures/current.json so future releases stay backwards-compatible.",
        );

        const missingLimits = Object.keys(ManagedPolicyLimits.fields).filter(
          (key) => !(key in limits),
        );
        assert.deepEqual(
          missingLimits,
          [],
          "Add newly added policy limits to apps/server/src/policy/fixtures/current.json.",
        );

        const missingUpdates = Object.keys(ManagedUpdatesPolicy.fields).filter(
          (key) => !(key in updates),
        );
        assert.deepEqual(
          missingUpdates,
          [],
          "Add newly added limits.updates fields to apps/server/src/policy/fixtures/current.json.",
        );

        const missingProviderLimits = Object.keys(ManagedProviderLimits.fields).filter(
          (key) => !(key in providers),
        );
        assert.deepEqual(
          missingProviderLimits,
          [],
          "Add newly added limits.providers fields to apps/server/src/policy/fixtures/current.json.",
        );

        const missingDrivers = BUILT_IN_DRIVERS.map((driver) => driver.driverKind).filter(
          (driver) => !allowedDrivers.has(driver),
        );
        assert.deepEqual(
          missingDrivers,
          [],
          "Add newly built-in provider drivers to limits.providers.allowedDrivers in apps/server/src/policy/fixtures/current.json.",
        );

        const coveredInstanceFields = new Set(
          Object.values(instances).flatMap((instance) => Object.keys(instance)),
        );
        const missingInstanceFields = Object.keys(ManagedProviderInstance.fields).filter(
          (key) => !coveredInstanceFields.has(key),
        );
        assert.deepEqual(
          missingInstanceFields,
          [],
          "Cover every limits.providers.instances field in apps/server/src/policy/fixtures/current.json.",
        );
      }),
  );
});

it.effect("reads the dev policy path only on the dev channel", () =>
  Effect.gen(function* () {
    const devFile = "/scratch/policy.json";
    const machine = Layer.mergeAll(
      NodeCrypto.layer,
      FetchHttpClient.layer,
      Path.layer,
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
