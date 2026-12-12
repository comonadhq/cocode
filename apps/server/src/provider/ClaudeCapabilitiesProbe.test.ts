// @effect-diagnostics nodeBuiltinImport:off - cleanup uses Node's retrying rm, which the FileSystem service does not expose.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, type ServerProvider } from "@cocode/contracts";
import { vi } from "vite-plus/test";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  buildClaudeCapabilitiesProbeQueryOptions,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
  spawnClaudeProbeThroughLauncher,
} from "./ClaudeProvider.ts";
import * as LaunchedChild from "../process/launchedChild.ts";
import * as NonBlockingSpawner from "../process/NonBlockingSpawner.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

it("drops strict MCP mode, and only that, next to an administrator's managed-mcp.json", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController: new AbortController(),
    environment: { HOME: "/home/user" },
    cwd: undefined,
    managedMcpConfig: true,
  });

  // Claude exits before initializing when handed --strict-mcp-config here.
  assert.equal(options.strictMcpConfig, undefined);
  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

it.effect("reports a deleted worktree's scan as finished, not pending", () =>
  Effect.gen(function* () {
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({}),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      "/nonexistent/cocode-deleted-worktree",
      { HOME: "/nonexistent/cocode-home" },
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["linux", "win32"] as const)(
  "[control:sync-setup-53015] [control:sync-fix-50299] keeps the %s probe subprocess alive while gateway model discovery can finish",
  (platform) =>
    Effect.gen(function* () {
      let abortSignal: AbortSignal | undefined;
      let probeFile: string | undefined;
      let contents: unknown;
      let permissions: number | undefined;
      let spawnProbe: ClaudeSdk.Options["spawnClaudeCodeProcess"];
      const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
        abortSignal = options?.abortController?.signal;
        if (typeof options?.settings === "string") {
          probeFile = options.settings;
          contents = JSON.parse(NodeFS.readFileSync(probeFile, "utf8"));
          permissions = NodeFS.statSync(probeFile).mode & 0o777;
        }
        spawnProbe = options?.spawnClaudeCodeProcess;
        const response = {
          initializationResult: async () => ({
            account: { email: "dev@example.com", subscriptionType: "pro", tokenSource: "oauth" },
            commands: [
              { name: "review", description: "Review changes", argumentHint: "[path]" },
              {
                name: "mem:backup-setup",
                description: "Backup",
                argumentHint: ["setup|restore|status"],
              },
            ],
            models: [{ value: "gateway/claude-relay", displayName: "Relay", description: "" }],
          }),
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
            new Promise((_, reject) => reject(new Error("usage unavailable"))),
        } as ReturnType<typeof ClaudeSdk.query>;
        return Object.assign(response, {
          getSettings: () =>
            platform === "linux"
              ? Promise.resolve({
                  effective: { env: { ANTHROPIC_BASE_URL: "https://managed.example" } },
                })
              : Promise.reject(new Error("unsupported")),
        });
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
      const fileSystem = yield* FileSystem.FileSystem;
      const configDir = yield* fileSystem.makeTempDirectoryScoped();
      // Claude Code also reads these from settings.json, which is where gateway users set them.
      yield* fileSystem.writeFileString(
        `${configDir}/settings.json`,
        JSON.stringify({
          env: {
            ANTHROPIC_BASE_URL: "https://gateway.example",
            CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
          },
        }),
      );
      const env = {
        ANTHROPIC_AUTH_TOKEN: "fixture-token",
        ANTHROPIC_BASE_URL: "https://launch.example",
      };
      const launchArgs = `--settings '${JSON.stringify({ env: { ...env, PATH: "/ignored" }, apiKeyHelper: "/ignored", hooks: {} })}'`;
      const capabilities = yield* probeClaudeCapabilities(
        yield* decodeClaudeSettings({ binaryPath: "claude", launchArgs }),
        { HOME: configDir, PATH: configDir, CLAUDE_CONFIG_DIR: configDir },
        configDir,
      );
      assert.deepEqual(capabilities.slashCommands, [
        { name: "review", description: "Review changes", input: { hint: "[path]" } },
        { name: "mem:backup-setup", description: "Backup" },
      ]);
      assert.deepEqual(contents, { disableAllHooks: true, env });
      assert.strictEqual(permissions, 0o600);
      assert.isFalse(probeFile === undefined || (yield* fileSystem.exists(probeFile)));
      assert.strictEqual(
        capabilities.settingsBaseUrl,
        platform === "linux" ? "https://managed.example" : "https://launch.example",
      );
      assert.isFunction(spawnProbe);
      assert.deepEqual(
        capabilities.models?.map((model) => model.value),
        ["gateway/claude-relay"],
      );
      assert.equal(abortSignal?.aborted, false);
      yield* TestClock.adjust("3 seconds");
      assert.equal(abortSignal?.aborted, true);
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.provideService(HostProcess.Platform, platform),
    ),
);

it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "launches the Linux probe through the non-blocking spawner and preserves exported bash functions",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      yield* fileSystem.writeFileString(`${workspace}/claude`, '#!/bin/bash\ncocode_launch "$@"\n');
      yield* fileSystem.chmod(`${workspace}/claude`, 0o755);
      const launch = LaunchedChild.makeLaunch(yield* ChildProcessSpawner.ChildProcessSpawner);
      const child = spawnClaudeProbeThroughLauncher(launch)({
        command: "claude",
        args: ["--probe"],
        cwd: workspace,
        env: {
          PATH: `${workspace}:${(yield* HostProcess.Environment).PATH ?? ""}`,
          "BASH_FUNC_cocode_launch%%": '() { printf "%s %s\\n" "$PWD" "$*"; }',
        },
        // @effect-diagnostics-next-line abortControllerInEffect:off - The launcher exits on its own.
        signal: new AbortController().signal,
      });
      const output = yield* Effect.promise(() => child.stdout.setEncoding("utf8").toArray());
      assert.equal(output.join(""), `${workspace} --probe\n`);
    }).pipe(
      Effect.scoped,
      Effect.provide(NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);
