import { ProviderInstanceId } from "@cocode/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  makeClaudeCodeModelRoutes,
  resolveClaudeModelSettingsKey,
} from "./ClaudeCodeModelRoutes.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogApiModelId,
} from "./ClaudeModelCatalog.ts";

it.effect(
  "[control:int-claude-route] keeps Claude's reported routes within the matching instance and launch settings",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const probeCwd = yield* fs.makeTempDirectoryScoped({ prefix: "claude-model-probe-" });
      const configDir = yield* fs.makeTempDirectoryScoped({ prefix: "claude-model-config-" });
      const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "claude-model-checkout-" });
      const worktree = yield* fs.makeTempDirectoryScoped({ prefix: "claude-model-worktree-" });
      const linkedGit = path.join(checkout, ".git", "worktrees", "model-test");
      yield* fs.makeDirectory(linkedGit, { recursive: true });
      yield* fs.writeFileString(path.join(linkedGit, "commondir"), "../..\n");
      yield* fs.writeFileString(path.join(worktree, ".git"), `gitdir: ${linkedGit}\n`);

      const settingsKey = (cwd: string | null) =>
        resolveClaudeModelSettingsKey({
          cwd,
          settingSources: ["project", "local"],
          customConfigDir: configDir,
        }).pipe(Effect.provide(NodeServices.layer));
      const routes = yield* makeClaudeCodeModelRoutes(settingsKey);
      const otherInstance = yield* makeClaudeCodeModelRoutes(settingsKey);
      const base = BUNDLED_CLAUDE_MODEL_CATALOG;
      const selection = {
        instanceId: ProviderInstanceId.make("claude-test"),
        model: "claude-haiku-4-5",
      };
      const apiModel = (catalog: typeof base) => resolveClaudeCatalogApiModelId(catalog, selection);
      const probeScope = yield* settingsKey(probeCwd);
      yield* routes.record(
        [{ value: "haiku", resolvedModel: "global.anthropic.claude-haiku-4-5" }],
        probeScope,
      );
      assert.equal(apiModel(yield* routes.route(base, worktree)), "haiku");
      assert.equal(apiModel(yield* otherInstance.route(base, worktree)), selection.model);

      const launchOverride = { env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "changed-route" } };
      assert.equal(apiModel(yield* routes.route(base, worktree, launchOverride)), selection.model);

      yield* fs.makeDirectory(path.join(checkout, ".claude"));
      yield* fs.writeFileString(
        path.join(checkout, ".claude", "settings.local.json"),
        JSON.stringify(launchOverride),
      );
      assert.equal(apiModel(yield* routes.route(base, worktree)), selection.model);

      yield* fs.writeFileString(
        path.join(configDir, "settings.json"),
        JSON.stringify(launchOverride),
      );
      assert.equal(apiModel(yield* routes.route(base, probeCwd)), selection.model);
    }).pipe(Effect.provide(NodeServices.layer)),
);
