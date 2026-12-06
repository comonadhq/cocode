import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Project, ProjectId } from "@cocode/contracts";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentMcpServers from "./AgentMcpServers.ts";

const projectId = ProjectId.make("checkout");
const otherProjectId = ProjectId.make("other-checkout");
const project = Project.make({
  id: projectId,
  title: "Checkout",
  workspaceRoot: "/repo",
  scripts: [],
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

const withConfigs = Effect.fn("AgentMcpServersTest.withConfigs")(function* <E, R>(
  run: (claudeConfigPath: string) => Effect.Effect<void, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const claudeConfigPath = path.join(home, ".claude.json");
  yield* fs.writeFileString(
    claudeConfigPath,
    JSON.stringify({
      mcpServers: {
        tracker: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: {
            Authorization: "Bearer private-fixture",
            "X-Team": "${TEAM_ID}",
            "X-Invalid": 42,
          },
        },
        embedded: { url: "https://user:private-fixture@tracker.example/mcp" },
      },
      projects: { "/repo": { mcpServers: { private: { command: "project-only" } } } },
    }),
  );
  yield* fs.makeDirectory(path.join(home, ".codex"));
  yield* fs.writeFileString(
    path.join(home, ".codex", "config.toml"),
    '[mcp_servers.notes]\ncommand = "notes-mcp"\nargs = ["--stdio"]\nenv_vars = ["NOTES_HOME"]\n',
  );
  yield* run(claudeConfigPath).pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const dependencies = AgentMcpServers.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
      }),
      ServerSettings.layerTest({
        projectSettingsOverrides: {
          [projectId]: { mcpServers: { existing: { enabled: false } } },
          [otherProjectId]: { mcpServers: { tracker: { enabled: true } } },
        },
      }),
    ),
  ),
);

it.effect("discovers user MCP servers without revealing file paths or literal credentials", () =>
  withConfigs(() =>
    Effect.gen(function* () {
      const service = yield* AgentMcpServers.AgentMcpServers;
      const { candidates } = yield* service.preview;
      assert.deepStrictEqual(
        candidates.map(({ revision, ...candidate }) => {
          assert.match(revision, /^[a-f0-9]{64}$/);
          return candidate;
        }),
        [
          {
            source: "claude",
            name: "tracker",
            transport: "http",
            enabled: false,
            omittedValues: 2,
          },
          { source: "codex", name: "notes", transport: "stdio", enabled: true, omittedValues: 0 },
        ],
      );
      assert.ok(!JSON.stringify(candidates).includes("private-fixture"));
    }),
  ).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.effect("imports current previews on the chosen destinations and protects other settings", () =>
  withConfigs((claudeConfigPath) =>
    Effect.gen(function* () {
      const service = yield* AgentMcpServers.AgentMcpServers;
      const settings = yield* ServerSettings.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const { candidates } = yield* service.preview;
      const [tracker, notes] = candidates;
      assert.ok(tracker);
      assert.ok(notes);
      const selection = {
        source: tracker.source,
        name: tracker.name,
        revision: tracker.revision,
        projectId,
      };
      const original = yield* fs.readFileString(claudeConfigPath);
      yield* fs.writeFileString(
        claudeConfigPath,
        original.replace("https://tracker.example/mcp", "https://tracker.example/v2"),
      );
      assert.include(yield* service.importServer(selection).pipe(Effect.flip), {
        _tag: "AgentMcpImportError",
        reason: "config-changed",
      });
      yield* fs.writeFileString(claudeConfigPath, original);
      assert.include(
        yield* service
          .importServer({ ...selection, projectId: ProjectId.make("missing") })
          .pipe(Effect.flip),
        { _tag: "AgentMcpImportError", reason: "project-unavailable" },
      );
      yield* service.importServer(selection);
      const saved = yield* settings.getSettings;
      assert.deepStrictEqual(saved.mcpServers, {});
      assert.deepStrictEqual(saved.projectSettingsOverrides[projectId]?.mcpServers, {
        existing: { enabled: false },
        tracker: {
          enabled: false,
          transport: {
            type: "http",
            url: "https://tracker.example/mcp",
            headers: [{ name: "X-Team", value: "${TEAM_ID}", sensitive: false }],
          },
        },
      });
      assert.deepStrictEqual(saved.projectSettingsOverrides[otherProjectId]?.mcpServers, {
        tracker: { enabled: true },
      });
      assert.include(yield* service.importServer(selection).pipe(Effect.flip), {
        _tag: "ServerSettingsError",
        operation: "import-mcp-server-name-in-use",
      });
      yield* service.importServer({
        source: notes.source,
        name: notes.name,
        revision: notes.revision,
      });
      assert.deepStrictEqual((yield* settings.getSettings).mcpServers, {
        notes: {
          enabled: true,
          transport: {
            type: "stdio",
            command: "notes-mcp",
            args: ["--stdio"],
            env: [{ name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false }],
          },
        },
      });
    }),
  ).pipe(Effect.scoped, Effect.provide(dependencies)),
);
