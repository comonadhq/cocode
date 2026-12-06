import { AuthSessionId, EnvironmentId, IsoDateTime, ProjectId } from "@cocode/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSignIn from "./McpSignIn.ts";

it.effect("[control:post-140-mcp-statuses] lists shared sign-ins for the selected scope", () => {
  const projectId = ProjectId.make("checkout");
  const environmentId = EnvironmentId.make("environment");
  const caller = { environmentId, sessionId: AuthSessionId.make("session") };
  const at = IsoDateTime.make("2026-12-06T08:00:00.000Z");
  const project = ProjectStore.ProjectRow.make({
    projectId,
    title: "Checkout",
    hasCustomTitle: false,
    workspaceRoot: "/fixture",
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
  });
  const layer = McpSignIn.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
        }),
        Layer.mock(McpGateway.McpGateway)({
          account: Effect.succeed({ id: "account", linkStamp: "link" }),
        }),
        Layer.mock(McpClientOAuth.McpClientOAuth)({
          holdsToken: (target) => {
            expect(target.accountId).toBe("account");
            expect(target.environmentId).toBe(environmentId);
            return Effect.succeed(target.transport.url === "https://project.example/mcp");
          },
        }),
        ServerSettings.layerTest({
          mcpGatewayEnabled: true,
          mcpServers: {
            tracker: {
              enabled: true,
              transport: { type: "http", url: "https://host.example/mcp" },
            },
            command: { enabled: true, transport: { type: "stdio", command: "command" } },
            insecure: {
              enabled: true,
              transport: { type: "http", url: "http://insecure.example/mcp" },
            },
          },
          projectSettingsOverrides: {
            [projectId]: {
              mcpServers: {
                tracker: {
                  enabled: true,
                  transport: { type: "http", url: "https://project.example/mcp" },
                },
              },
            },
          },
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const service = yield* McpSignIn.McpSignIn;
    expect(yield* service.configure({ kind: "statuses" }, caller)).toEqual({
      kind: "statuses",
      servers: [{ server: "tracker", signedIn: false }],
    });
    expect(yield* service.configure({ kind: "statuses", projectId }, caller)).toEqual({
      kind: "statuses",
      servers: [{ server: "tracker", signedIn: true }],
    });
    expect(
      yield* service
        .configure({ kind: "statuses", projectId: ProjectId.make("missing") }, caller)
        .pipe(Effect.flip),
    ).toMatchObject({ detail: "The selected project is unavailable." });
  }).pipe(Effect.provide(layer));
});
