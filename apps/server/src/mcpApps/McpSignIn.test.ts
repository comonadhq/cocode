import { assert, it } from "@effect/vitest";
import {
  type McpServerConfig,
  type ResolvedMcpServer,
  ProjectId,
  McpServerName,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@cocode/contracts";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSignIn from "./McpSignIn.ts";

const threadId = ThreadId.make("thread-a");
const providerThreadId = ProviderThreadId.make("provider-thread-a");
const providerSessionId = ProviderSessionId.make("provider-session-a");
const claude = ProviderInstanceId.make("claudeAgent");
const input = { threadId, providerThreadId, server: McpServerName.make("logs") };

const harness = (options: {
  readonly enabled: boolean;
  readonly immediate?: boolean;
  /** CoCode's discovery finds no OAuth sign-in for the server. */
  readonly cocodeCantSignIn?: boolean;
  /** CoCode refused where the server sends its sign-in. */
  readonly untrusted?: boolean;
  /** Settings no longer have the server the route was recorded for. */
  readonly removed?: boolean;
  /** The thread's session already reaches the server through the gateway. */
  readonly routed?: boolean;
  /** The server was added after the session was prepared, so it has no route yet. */
  readonly unrouted?: boolean;
  /** The provider can't connect a server again in its live session. */
  readonly noReconnect?: boolean;
  readonly busy?: boolean;
  /** Another thread still works on the shared provider session. */
  readonly othersWorking?: boolean;
}) => {
  const calls = {
    cocodeCompleted: [] as Array<string>,
    native: [] as Array<string>,
    released: 0,
    reconnected: [] as Array<string>,
  };
  const layer = McpSignIn.layer.pipe(
    Layer.provide(Layer.mock(McpSignInNotices.McpSignInNotices)({})),
    Layer.provide(
      Layer.mock(McpGateway.McpGateway)({
        routes: () => Effect.succeed(options.routed === true),
        signInTarget: (_thread, providerInstanceId, name) =>
          Effect.succeed(
            name === "logs" && providerInstanceId === claude && options.unrouted !== true
              ? {
                  name: McpServerName.make("logs"),
                  transport: { type: "http", url: "https://logs.example/mcp", headers: [] },
                }
              : undefined,
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(McpClientOAuth.McpClientOAuth)({
        start: (server) =>
          options.cocodeCantSignIn || options.untrusted
            ? Effect.fail(
                new McpClientOAuth.McpClientOAuthError({
                  server: server.name,
                  detail: options.untrusted
                    ? "logs sends its sign-in to a server it doesn't trust."
                    : "logs doesn't offer an OAuth sign-in.",
                  ...(options.untrusted ? { untrusted: true } : {}),
                }),
              )
            : Effect.succeed({ authorizationUrl: "https://logs.example/authorize" }),
        complete: (_server, callbackUrl) =>
          Effect.sync(() => void calls.cocodeCompleted.push(callbackUrl)),
      }),
    ),
    Layer.provideMerge(
      ServerSettings.ServerSettingsService.layerTest({
        mcpGatewayEnabled: options.enabled,
        mcpServers: options.removed
          ? {}
          : {
              logs: {
                enabled: true,
                transport: { type: "http", url: "https://logs.example/mcp", headers: [] },
              },
            },
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: () =>
          Effect.succeed({ projectId: null, toolOverrides: undefined } as never),
        getThreadRecords: () =>
          Effect.succeed({ runtimeRequests: [], providerThreads: [] } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () =>
          Effect.succeed({
            providerThreads: [
              { id: providerThreadId, providerSessionId, providerInstanceId: claude },
            ],
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
        get: () =>
          Effect.succeedSome({
            mcpSignIn: {
              start: () =>
                Effect.sync(() => {
                  calls.native.push("start");
                  return {
                    authorizationUrl: options.immediate ? null : "https://agent.example/authorize",
                  };
                }),
              complete: () => Effect.sync(() => void calls.native.push("complete")),
              ...(options.noReconnect
                ? {}
                : {
                    reconnect: ({ server }: { server: string }) =>
                      Effect.sync(() => void calls.reconnected.push(server)),
                  }),
            },
          } as never),
        isLive: () => Effect.succeed(true),
        otherWorkingThreads: () =>
          Effect.succeed(options.othersWorking ? [ThreadId.make("thread-b")] : []),
        releaseUnlessBusy: (release) =>
          Effect.gen(function* () {
            if (options.busy === true || (yield* release.keepIf ?? Effect.succeed(false))) {
              return false;
            }
            calls.released += 1;
            return true;
          }),
      }),
    ),
  );
  return { calls, layer, signIn: McpSignIn.McpSignIn.pipe(Effect.provide(layer)) };
};

const callbackUrl = "http://127.0.0.1:4000/callback?code=c";

it.effect("signs a gateway server in through CoCode, then reopens the idle agent through it", () =>
  Effect.gen(function* () {
    // Routed when the session started, or added after it and so not routed yet.
    for (const unrouted of [false, true]) {
      const { calls, signIn } = harness({ enabled: true, unrouted });
      const service = yield* signIn;
      const started = yield* service.start(input);
      assert.strictEqual(started.authorizationUrl, "https://logs.example/authorize");
      yield* service.complete({ ...input, callbackUrl });
      assert.deepStrictEqual(calls.cocodeCompleted, [callbackUrl]);
      assert.deepStrictEqual(calls.native, []);
      assert.strictEqual(calls.released, 1);
    }
  }),
);

it.effect("keeps the agent's own sign-in when Labs is off or CoCode can't sign the server in", () =>
  Effect.gen(function* () {
    for (const options of [{ enabled: false }, { enabled: true, cocodeCantSignIn: true }]) {
      const { calls, signIn } = harness(options);
      const service = yield* signIn;
      const started = yield* service.start(input);
      assert.strictEqual(started.authorizationUrl, "https://agent.example/authorize");
      yield* service.complete({ ...input, callbackUrl });
      assert.deepStrictEqual(calls.native, ["start", "complete"]);
      assert.deepStrictEqual(calls.cocodeCompleted, []);
      assert.strictEqual(calls.released, 0);
    }
  }),
);

it.effect("finishes a sign-in only with the owner that started it", () =>
  Effect.gen(function* () {
    // Without a CoCode start, a pasted address goes to the agent, never to CoCode's OAuth.
    const unstarted = harness({ enabled: true });
    yield* (yield* unstarted.signIn).complete({ ...input, callbackUrl });
    assert.deepStrictEqual(unstarted.calls.cocodeCompleted, []);
    assert.deepStrictEqual(unstarted.calls.native, ["complete"]);
  }),
);

it.effect("never falls back to the agent when CoCode refused to trust the sign-in server", () =>
  Effect.gen(function* () {
    const { calls, signIn } = harness({ enabled: true, untrusted: true });
    const error = yield* Effect.flip((yield* signIn).start(input));
    assert.include(error.detail, "doesn't trust");
    assert.deepStrictEqual(calls.native, []);
  }),
);

it.effect("checks the server against current settings, and spares a session already routed", () =>
  Effect.gen(function* () {
    // Removed since the route was recorded: CoCode no longer signs it in; the agent's own card does.
    const removed = harness({ enabled: true, removed: true });
    const started = yield* (yield* removed.signIn).start(input);
    assert.strictEqual(started.authorizationUrl, "https://agent.example/authorize");

    // A lost grant on a routed server: the same live session connects it again.
    const routed = harness({ enabled: true, routed: true });
    const service = yield* routed.signIn;
    yield* service.start(input);
    yield* service.complete({ ...input, callbackUrl });
    assert.deepStrictEqual(routed.calls.cocodeCompleted, [callbackUrl]);
    assert.deepStrictEqual(routed.calls.reconnected, ["logs"]);
    assert.strictEqual(routed.calls.released, 0);

    // A provider that can't reconnect in place reopens the session instead.
    const reopening = harness({ enabled: true, routed: true, noReconnect: true });
    const other = yield* reopening.signIn;
    yield* other.start(input);
    yield* other.complete({ ...input, callbackUrl });
    assert.strictEqual(reopening.calls.released, 1);
  }),
);

it.effect("keeps a provider session another thread still works on", () =>
  Effect.gen(function* () {
    const { calls, signIn } = harness({ enabled: true, othersWorking: true });
    const service = yield* signIn;
    yield* service.start(input);
    yield* service.complete({ ...input, callbackUrl });
    assert.deepStrictEqual(calls.cocodeCompleted, [callbackUrl]);
    assert.strictEqual(calls.released, 0);
  }),
);

/** Settings → Tools: the environment's servers, with an OAuth double that remembers sign-ins. */
const toolsHarness = (
  enabled: boolean,
  options: {
    readonly signOutFails?: boolean;
    readonly extraServers?: Readonly<Record<string, McpServerConfig>>;
    readonly initialSignedIn?: ReadonlyArray<string>;
    readonly projectSettingsOverrides?: NonNullable<
      Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0]
    >["projectSettingsOverrides"];
  } = {},
) => {
  // `old` is switched off in settings but still holds CoCode's sign-in.
  // Grants by server name and configured client, as the real store matches them.
  const grantOf = (server: ResolvedMcpServer) =>
    `${server.name}\n${server.transport.type === "http" ? (server.transport.oauth?.clientId ?? "") : ""}`;
  const signedIn = new Set<string>(["old\n", ...(options.initialSignedIn ?? [])]);
  const calls = { serverChanged: [] as Array<string>, notices: [] as Array<string> };
  const layer = McpSignIn.layer.pipe(
    Layer.provide(
      Layer.mock(McpSignInNotices.McpSignInNotices)({
        announce: (_thread, server, requested) =>
          Effect.sync(() => void calls.notices.push(`${server}${requested ? " (requested)" : ""}`)),
      }),
    ),
    Layer.provide(
      Layer.mock(McpGateway.McpGateway)({
        serverChanged: (name) => Effect.sync(() => void calls.serverChanged.push(name)),
        threadsOffering: () => Effect.succeed([]),
      }),
    ),
    Layer.provide(
      Layer.mock(McpClientOAuth.McpClientOAuth)({
        // `old`'s token endpoint is down: its status can't be read, but the grant is kept.
        status: (server) =>
          Effect.succeed(
            server.name === "docs" || server.name === "old"
              ? undefined
              : signedIn.has(grantOf(server))
                ? ("signedIn" as const)
                : ("signedOut" as const),
          ),
        holdsToken: (server) => Effect.succeed(signedIn.has(grantOf(server))),
        start: () => Effect.succeed({ authorizationUrl: "https://logs.example/authorize" }),
        complete: (server) => Effect.sync(() => void signedIn.add(grantOf(server))),
        signOut: (server) =>
          options.signOutFails
            ? Effect.fail(
                new McpClientOAuth.McpClientOAuthError({
                  server: server.name,
                  detail: `Couldn't sign out of ${server.name}.`,
                }),
              )
            : Effect.sync(() => void signedIn.delete(grantOf(server))),
      }),
    ),
    Layer.provideMerge(
      ServerSettings.ServerSettingsService.layerTest({
        mcpGatewayEnabled: enabled,
        ...(options.projectSettingsOverrides === undefined
          ? {}
          : { projectSettingsOverrides: options.projectSettingsOverrides }),
        mcpServers: {
          logs: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://logs.example/mcp",
              headers: [{ name: "X-Api-Key", value: "header-secret", sensitive: true }],
              oauth: {
                clientId: "client",
                clientSecret: { value: "client-secret", sensitive: true },
              },
            },
          },
          docs: {
            enabled: true,
            transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
          },
          old: {
            enabled: false,
            transport: { type: "http", url: "https://old.example/mcp", headers: [] },
          },
          plain: {
            enabled: true,
            transport: { type: "http", url: "http://plain.example/mcp", headers: [] },
          },
          ...options.extraServers,
          files: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "files-mcp",
              args: [],
              env: [{ name: "FILES_TOKEN", value: "env-secret", sensitive: true }],
            },
          },
        },
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: () =>
          Effect.succeed({ projectId: null, toolOverrides: undefined } as never),
        getThreadRecords: () =>
          Effect.succeed({
            runs: [
              {
                id: "run-a",
                status: "running",
                providerThreadId,
                rootNodeId: null,
                providerInstanceId: claude,
              },
            ],
          } as never),
      }),
    ),
    Layer.provide(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
  );
  return { calls, signedIn, layer, signIn: McpSignIn.McpSignIn.pipe(Effect.provide(layer)) };
};

it.effect(
  "[control:post-140-mcp-statuses] lists the environment's servers for the gateway without a secret",
  () =>
    Effect.gen(function* () {
      const service = yield* toolsHarness(true).signIn;
      const listed = yield* service.gatewayServers();
      assert.deepStrictEqual(listed, {
        enabled: true,
        servers: [
          { name: "docs", summary: "https://docs.example/mcp", signIn: "no-sign-in" },
          {
            name: "files",
            summary: "files-mcp",
            unavailable: "runs-locally",
            signIn: "no-sign-in",
          },
          { name: "logs", summary: "https://logs.example/mcp", signIn: "signed-out" },
          {
            name: "old",
            summary: "https://old.example/mcp",
            unavailable: "turned-off",
            signIn: "signed-in",
          },
          {
            name: "plain",
            summary: "http://plain.example/mcp",
            unavailable: "insecure-address",
            signIn: "no-sign-in",
          },
        ],
      });
      for (const secret of ["header-secret", "client-secret", "env-secret", "X-Api-Key"]) {
        assert.notInclude(JSON.stringify(listed), secret);
      }
    }),
);

it.effect(
  "[control:sync-fix-51141-mcp-restore] only a completed sign-in restores that server's notices",
  () =>
    Effect.gen(function* () {
      for (const owner of ["agent", "immediate", "gateway", "tools", "refused"]) {
        const { layer } =
          owner === "tools"
            ? toolsHarness(true)
            : harness({
                enabled: owner === "gateway" || owner === "refused",
                immediate: owner === "immediate",
                untrusted: owner === "refused",
              });
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const service = yield* McpSignIn.McpSignIn;
          const names = settings.getSettings.pipe(
            Effect.map((current) => current.dismissedMcpSignIns),
          );
          for (const server of ["logs", "other.logs"]) {
            yield* settings.updateSettings({
              setMcpSignInNoticeDismissed: { server, dismissed: true },
            });
          }
          if (owner === "refused") {
            yield* Effect.flip(service.start(input));
            assert.deepStrictEqual(yield* names, ["logs", "other.logs"]);
            return;
          }
          if (owner === "tools") {
            yield* service.gatewaySignInStart(input);
            assert.deepStrictEqual(yield* names, ["logs", "other.logs"]);
            yield* service.gatewaySignInComplete({ ...input, callbackUrl });
          } else {
            const started = yield* service.start(input);
            if (started.authorizationUrl !== null) {
              assert.deepStrictEqual(yield* names, ["logs", "other.logs"]);
              yield* service.complete({ ...input, callbackUrl });
            }
          }
          assert.deepStrictEqual(yield* names, ["other.logs"]);
        }).pipe(Effect.provide(layer));
      }
    }),
);

it.effect("signs a server in and out from Settings, and only while CoCode can serve it", () =>
  Effect.gen(function* () {
    const { calls, signIn } = toolsHarness(true);
    const service = yield* signIn;
    const logs = { server: McpServerName.make("logs") };
    yield* service.gatewaySignInStart(logs);
    yield* service.gatewaySignInComplete({ ...logs, callbackUrl });
    const signedIn = (yield* service.gatewayServers()).servers.find((s) => s.name === "logs");
    assert.strictEqual(signedIn?.signIn, "signed-in");

    // Signing out ends open relays, so routed agents ask for a sign-in again.
    yield* service.gatewaySignOut(logs);
    const signedOut = (yield* service.gatewayServers()).servers.find((s) => s.name === "logs");
    assert.strictEqual(signedOut?.signIn, "signed-out");
    // Only that server's relays end.
    assert.deepStrictEqual(calls.serverChanged, ["logs"]);

    // Nothing to sign in for a command server, plain HTTP off this machine, or with Labs off.
    for (const name of ["files", "plain"]) {
      const error = yield* Effect.flip(
        service.gatewaySignInStart({ server: McpServerName.make(name) }),
      );
      assert.include(error.detail, "can't sign");
    }
    const off = yield* toolsHarness(false).signIn;
    assert.include((yield* Effect.flip(off.gatewaySignInStart(logs))).detail, "Turn on Labs");
    assert.strictEqual(
      (yield* off.gatewayServers()).servers.find((s) => s.name === "logs")?.unavailable,
      "labs-off",
    );
  }),
);

it.effect("signs a switched-off server out, and says when signing out fails", () =>
  Effect.gen(function* () {
    const service = yield* toolsHarness(true).signIn;
    const old = { server: McpServerName.make("old") };
    assert.include((yield* Effect.flip(service.gatewaySignInStart(old))).detail, "can't sign");
    yield* service.gatewaySignOut(old);
    const listed = (yield* service.gatewayServers()).servers.find((s) => s.name === "old");
    assert.notStrictEqual(listed?.signIn, "signed-in");

    const failing = yield* toolsHarness(true, { signOutFails: true }).signIn;
    const error = yield* Effect.flip(failing.gatewaySignOut(old));
    assert.include(error.detail, "Couldn't sign out");
  }),
);

it.effect("asks an agent's thread to sign in to a server it adds, and forgets one it removes", () =>
  Effect.gen(function* () {
    const { calls, signIn } = toolsHarness(true);
    const service = yield* signIn;
    const name = McpServerName.make("added");
    const added = {
      enabled: true,
      transport: { type: "http" as const, url: "https://added.example/mcp", headers: [] },
    };
    yield* service.saveServer({ threadId, name, config: added });
    // `docs` takes no sign-in, so saving it again asks its thread nothing.
    yield* service.saveServer({
      threadId,
      name: McpServerName.make("docs"),
      config: {
        enabled: true,
        transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
      },
    });
    assert.deepStrictEqual(calls.notices, ["added (requested)"]);

    yield* service.gatewaySignInStart({ server: name });
    yield* service.gatewaySignInComplete({ server: name, callbackUrl });
    yield* service.saveServer({ threadId, name, config: null });
    assert.deepStrictEqual(calls.serverChanged, ["added"]);
    // Added back, it starts signed out: no grant outlives its server.
    yield* service.saveServer({ threadId: undefined, name, config: added });
    const readded = (yield* service.gatewayServers()).servers.find((s) => s.name === "added");
    assert.strictEqual(readded?.signIn, "signed-out");
  }),
);

it.effect("lists a server's saved address, never one its variables expanded", () =>
  Effect.gen(function* () {
    const service = yield* toolsHarness(true, {
      extraServers: {
        keyed: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://keyed.example/mcp?key=${COCODE_TEST_MCP_KEY}",
            headers: [],
          },
        },
      },
    }).signIn;
    const listed = yield* service
      .gatewayServers()
      .pipe(Effect.provideService(HostProcess.Environment, { COCODE_TEST_MCP_KEY: "key-secret" }));
    const keyed = listed.servers.find((server) => server.name === "keyed");
    assert.strictEqual(keyed?.summary, "https://keyed.example/mcp?key=${COCODE_TEST_MCP_KEY}");
    assert.notInclude(JSON.stringify(listed), "key-secret");
  }),
);

it.effect("keeps a sign-in a project's own server at the same address still uses", () =>
  Effect.gen(function* () {
    const url = "https://shared.example/mcp";
    const shared = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
    const service = yield* toolsHarness(true, {
      extraServers: { shared },
      projectSettingsOverrides: {
        [ProjectId.make("project-a")]: { mcpServers: { shared } },
      },
    }).signIn;
    const name = McpServerName.make("shared");
    yield* service.gatewaySignInStart({ server: name });
    yield* service.gatewaySignInComplete({ server: name, callbackUrl });
    yield* service.saveServer({ threadId: undefined, name, config: null });
    // Added back, the environment's server finds the project's grant still there.
    yield* service.saveServer({ threadId: undefined, name, config: shared });
    const listed = (yield* service.gatewayServers()).servers.find((s) => s.name === "shared");
    assert.strictEqual(listed?.signIn, "signed-in");
  }),
);

it.effect(
  "keeps a sign-in a project's server shares through a variable naming the same address",
  () =>
    Effect.gen(function* () {
      const url = "https://shared.example/mcp";
      const shared = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
      const service = yield* toolsHarness(true, {
        extraServers: { shared },
        projectSettingsOverrides: {
          [ProjectId.make("project-a")]: {
            mcpServers: {
              shared: {
                enabled: true,
                transport: { type: "http", url: "${COCODE_TEST_SHARED_URL}", headers: [] },
              },
            },
          },
        },
      }).signIn;
      const name = McpServerName.make("shared");
      yield* Effect.gen(function* () {
        yield* service.gatewaySignInStart({ server: name });
        yield* service.gatewaySignInComplete({ server: name, callbackUrl });
        yield* service.saveServer({ threadId: undefined, name, config: null });
        yield* service.saveServer({ threadId: undefined, name, config: shared });
        const listed = (yield* service.gatewayServers()).servers.find((s) => s.name === "shared");
        assert.strictEqual(listed?.signIn, "signed-in");
      }).pipe(Effect.provideService(HostProcess.Environment, { COCODE_TEST_SHARED_URL: url }));
    }),
);

it.effect("keeps the sign-in when a server's address is saved as the variable naming it", () =>
  Effect.gen(function* () {
    const url = "https://named.example/mcp";
    const literal = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
    const service = yield* toolsHarness(true, { extraServers: { named: literal } }).signIn;
    const name = McpServerName.make("named");
    yield* Effect.gen(function* () {
      yield* service.gatewaySignInStart({ server: name });
      yield* service.gatewaySignInComplete({ server: name, callbackUrl });
      yield* service.saveServer({
        threadId: undefined,
        name,
        config: {
          enabled: true,
          transport: { type: "http", url: "${COCODE_TEST_NAMED_URL}", headers: [] },
        },
      });
      const listed = (yield* service.gatewayServers()).servers.find((s) => s.name === "named");
      assert.strictEqual(listed?.signIn, "signed-in");
    }).pipe(Effect.provideService(HostProcess.Environment, { COCODE_TEST_NAMED_URL: url }));
  }),
);

it.effect("signs out a grant a project's server at the same address can't use", () =>
  Effect.gen(function* () {
    const url = "https://shared.example/mcp";
    const shared = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
    const harness = toolsHarness(true, {
      extraServers: { shared },
      // Even when the project's own client is already signed in, its grant is separate.
      initialSignedIn: ["shared\nproject-client"],
      projectSettingsOverrides: {
        [ProjectId.make("project-a")]: {
          mcpServers: {
            // Its own registered client: the environment's automatic grant isn't its to use.
            shared: {
              enabled: true,
              transport: { ...shared.transport, oauth: { clientId: "project-client" } },
            },
          },
        },
      },
    });
    const service = yield* harness.signIn;
    const name = McpServerName.make("shared");
    yield* service.gatewaySignInStart({ server: name });
    yield* service.gatewaySignInComplete({ server: name, callbackUrl });
    yield* service.saveServer({ threadId: undefined, name, config: null });
    assert.isTrue(harness.signedIn.has("shared\nproject-client"));
    yield* service.saveServer({ threadId: undefined, name, config: shared });
    const listed = (yield* service.gatewayServers()).servers.find((s) => s.name === "shared");
    assert.strictEqual(listed?.signIn, "signed-out");
  }),
);

it.effect(
  "lists, signs in, and signs out project-specific MCP servers without affecting environment grants",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-custom");
      const harness = toolsHarness(true, {
        projectSettingsOverrides: {
          [projectId]: {
            mcpServers: {
              project_only: {
                enabled: true,
                transport: {
                  type: "http",
                  url: "https://project-only.example/mcp",
                  headers: [],
                },
              },
              logs: {
                enabled: true,
                transport: {
                  type: "http",
                  url: "https://logs.example/mcp",
                  headers: [],
                  oauth: { clientId: "project-client" },
                },
              },
            },
          },
        },
      });
      const service = yield* harness.signIn;
      const envLogs = { server: McpServerName.make("logs") };
      const projectLogs = { server: McpServerName.make("logs"), projectId };
      const projectOnly = { server: McpServerName.make("project_only"), projectId };

      // Sign in both the environment server and both project-specific servers.
      yield* service.gatewaySignInStart(envLogs);
      yield* service.gatewaySignInComplete({ ...envLogs, callbackUrl });
      yield* service.gatewaySignInStart(projectLogs);
      yield* service.gatewaySignInComplete({ ...projectLogs, callbackUrl });
      yield* service.gatewaySignInStart(projectOnly);
      yield* service.gatewaySignInComplete({ ...projectOnly, callbackUrl });

      const listed = yield* service.gatewayServers({ projectId });
      assert.deepStrictEqual(
        listed.servers.map((s) => ({ name: s.name, signIn: s.signIn })),
        [
          { name: "logs", signIn: "signed-in" },
          { name: "project_only", signIn: "signed-in" },
        ],
      );

      // Signing out project servers leaves the environment's same-named grant untouched.
      yield* service.gatewaySignOut(projectLogs);
      yield* service.gatewaySignOut(projectOnly);
      const afterProject = yield* service.gatewayServers({ projectId });
      assert.deepStrictEqual(
        afterProject.servers.map((s) => ({ name: s.name, signIn: s.signIn })),
        [
          { name: "logs", signIn: "signed-out" },
          { name: "project_only", signIn: "signed-out" },
        ],
      );
      const envAfter = (yield* service.gatewayServers()).servers.find((s) => s.name === "logs");
      assert.strictEqual(envAfter?.signIn, "signed-in");
    }),
);
