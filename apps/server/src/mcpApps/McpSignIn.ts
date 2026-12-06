import * as NodeUtil from "node:util";
import {
  ProviderMcpSignInError,
  type ServerSettingsError,
  type AuthSessionId,
  type EnvironmentId,
  type McpServerSettingsInput,
  type McpServerSettingsResult,
  type ProviderMcpSignInCompleteInput,
  type ProviderMcpSignInCompleteResult,
  type ProviderMcpSignInStartInput,
  type ProviderMcpSignInStartResult,
  type ResolvedMcpServer,
} from "@cocode/contracts";
import * as McpProviderSessions from "@cocode/provider-core/server/McpProviderSessions";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { resolveMcpEnvironmentReferences } from "../mcp/mcpEnvironmentReferences.ts";
import { parseCredentialDestination } from "../mcp/mcpUpstreamDestination.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";

export class McpSignIn extends Context.Service<
  McpSignIn,
  {
    readonly start: (
      input: ProviderMcpSignInStartInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<ProviderMcpSignInStartResult, ProviderMcpSignInError>;
    readonly complete: (
      input: ProviderMcpSignInCompleteInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<ProviderMcpSignInCompleteResult, ProviderMcpSignInError>;
    readonly configure: (
      input: McpServerSettingsInput,
      caller: { readonly environmentId: EnvironmentId; readonly sessionId: AuthSessionId },
    ) => Effect.Effect<McpServerSettingsResult, ProviderMcpSignInError | ServerSettingsError>;
  }
>()("cocode/mcpApps/McpSignIn") {}

const isSignInError = Schema.is(ProviderMcpSignInError);
const signInOwner = (...parts: ReadonlyArray<string | null>) => JSON.stringify(parts);

function settingsSignInTargets(
  servers: ReadonlyArray<ResolvedMcpServer>,
  environmentId: EnvironmentId,
  accountId: string,
): ReadonlyArray<McpClientOAuth.McpOAuthServer> {
  return servers.flatMap(({ name, transport }) =>
    transport.type === "http" && parseCredentialDestination(transport.url) !== undefined
      ? [{ name, transport, environmentId, accountId }]
      : [],
  );
}

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const gateway = Option.getOrUndefined(yield* Effect.serviceOption(McpGateway.McpGateway));
  const oauth = Option.getOrUndefined(yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth));
  const credentials = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSessionRegistry.McpSessionRegistry),
  );
  const mcpSessions = Option.getOrUndefined(
    yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions),
  );
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectStore.ProjectStoreV2));
  const projections = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2),
  );
  const gatewayAttempts = new Map<string, { readonly owner: string; readonly expiresAt: number }>();
  const attemptKey = (input: ProviderMcpSignInStartInput, sessionId: AuthSessionId) =>
    JSON.stringify([sessionId, input.threadId, input.providerThreadId, input.server]);

  const fail = (server: string, detail: string) => new ProviderMcpSignInError({ server, detail });
  const stopped = (server: string) =>
    fail(server, "The agent session has ended. Send a message, then sign in again.");

  const resolve = Effect.fn("McpSignIn.resolve")(function* (input: ProviderMcpSignInStartInput) {
    const projection = yield* threadManagement.getThreadRecords(input.threadId, [
      "providerThreads",
    ]);
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === input.providerThreadId,
    );
    if (providerThread?.providerSessionId == null) return yield* stopped(input.server);
    const runtime = Option.getOrUndefined(
      yield* providerSessions.get(providerThread.providerSessionId),
    );
    if (runtime === undefined) return yield* stopped(input.server);
    return { providerThread, runtime };
  });

  const resolveGateway = Effect.fn("McpSignIn.resolveGateway")(function* (
    input: ProviderMcpSignInStartInput,
    sessionId: AuthSessionId,
  ) {
    if (
      gateway === undefined ||
      oauth === undefined ||
      credentials === undefined ||
      mcpSessions === undefined
    )
      return undefined;
    const credential = yield* mcpSessions.read(input.threadId);
    if (credential === undefined) return undefined;
    const target = yield* gateway.signInTarget(credential, input.server);
    if (target === undefined) return undefined;
    const { providerThread, runtime } = yield* resolve(input);
    if (
      providerThread.appThreadId !== undefined &&
      providerThread.appThreadId !== null &&
      providerThread.appThreadId !== input.threadId
    )
      return undefined;
    const scope = yield* credentials.resolve(
      credential.authorizationHeader.slice("Bearer ".length),
    );
    if (scope?.thread.providerSessionId !== credential.providerSessionId) return undefined;
    const caller = yield* providerSessions
      .acquireMcpCaller({
        threadId: input.threadId,
        credentialId: credential.providerSessionId,
        providerInstanceId: credential.providerInstanceId,
      })
      .pipe(Effect.scoped, Effect.option);
    if (Option.isNone(caller) || caller.value.providerSessionId !== runtime.providerSessionId)
      return undefined;
    return {
      gateway,
      oauth,
      target,
      credential,
      providerThread,
      runtime,
      owner: signInOwner(
        sessionId,
        credential.providerSessionId,
        runtime.providerSessionId,
        providerThread.id,
      ),
    };
  });

  const reopen = Effect.fn("McpSignIn.reopen")(function* (
    input: ProviderMcpSignInStartInput,
    target: NonNullable<Effect.Success<ReturnType<typeof resolveGateway>>>,
  ) {
    const { providerThread, runtime, credential } = target;
    const reconnect = runtime.mcpSignIn?.reconnect;
    if (reconnect !== undefined && (yield* target.gateway.routes(credential, input.server))) {
      yield* reconnect({ providerThread, server: input.server });
      return;
    }
    if (projections === undefined) return;
    const providerSessionId = runtime.providerSessionId;
    const keepIf = Effect.gen(function* () {
      const others = yield* providerSessions.otherWorkingThreads({
        providerSessionId,
        threadId: input.threadId,
      });
      if (others.length > 0) return true;
      const records = yield* projections.getThreadRecords(
        input.threadId,
        ["runtimeRequests", "providerThreads"],
        { runtimeRequestStatuses: ["pending"] },
      );
      return (
        records.runtimeRequests.some(
          (request) =>
            request.responseCapability.type === "live" &&
            request.responseCapability.providerSessionId === providerSessionId,
        ) ||
        records.providerThreads.some(
          (thread) =>
            thread.providerSessionId === providerSessionId &&
            (thread.pendingBackgroundTasks ?? []).length > 0,
        )
      );
    }).pipe(Effect.orElseSucceed(() => true));
    yield* providerSessions.releaseUnlessBusy({
      providerSessionId,
      ownProviderThreadIds: [],
      throughRunOrdinal: 0,
      keepIf,
      reason: "manual_shutdown",
      detail: `Signed in to ${input.server} through CoCode.`,
    });
  });

  /** Adapter and lookup failures can echo URLs or tokens, so callers see only a generic line. */
  const toSignInError = (input: ProviderMcpSignInStartInput, detail: string) => (cause: unknown) =>
    isSignInError(cause)
      ? Effect.fail(cause)
      : Predicate.isTagged(cause, "ProviderAdapterSessionStoppedError")
        ? Effect.fail(stopped(input.server))
        : Effect.logWarning("mcp-sign-in.failed", {
            threadId: input.threadId,
            server: input.server,
            cause: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
          }).pipe(Effect.andThen(Effect.fail(fail(input.server, detail))));

  const start = Effect.fn("McpSignIn.start")(
    function* (input: ProviderMcpSignInStartInput, sessionId: AuthSessionId) {
      const now = yield* Clock.currentTimeMillis;
      for (const [key, attempt] of gatewayAttempts) {
        if (attempt.expiresAt <= now) gatewayAttempts.delete(key);
      }
      const target = yield* resolveGateway(input, sessionId);
      const key = attemptKey(input, sessionId);
      if (target !== undefined) {
        const started = yield* target.oauth.start(target.target, target.owner).pipe(Effect.result);
        if (started._tag === "Success") {
          gatewayAttempts.set(key, {
            owner: target.owner,
            expiresAt: (yield* Clock.currentTimeMillis) + McpClientOAuth.MCP_OAUTH_ATTEMPT_TTL_MS,
          });
          return { authorizationUrl: started.success.authorizationUrl, signedInAt: null };
        }
        if (
          started.failure.untrusted ||
          target.runtime.mcpSignIn === undefined ||
          (yield* target.gateway.routes(target.credential, input.server))
        ) {
          return yield* fail(input.server, started.failure.detail);
        }
      }
      gatewayAttempts.delete(key);
      const { providerThread, runtime } = yield* resolve(input);
      const mcpSignIn = runtime.mcpSignIn;
      if (mcpSignIn === undefined)
        return yield* fail(input.server, "This agent cannot sign in to MCP servers from CoCode.");
      const { authorizationUrl } = yield* mcpSignIn.start({
        providerThread,
        server: input.server,
      });
      return {
        authorizationUrl,
        signedInAt: authorizationUrl === null ? DateTime.formatIso(yield* DateTime.now) : null,
      };
    },
    (effect, input) =>
      effect.pipe(
        Effect.catch(toSignInError(input, `Couldn't start the sign-in to ${input.server}.`)),
      ),
  );

  const complete = Effect.fn("McpSignIn.complete")(
    function* (input: ProviderMcpSignInCompleteInput, sessionId: AuthSessionId) {
      const key = attemptKey(input, sessionId);
      const attempt = gatewayAttempts.get(key);
      if (attempt !== undefined) {
        const target = yield* resolveGateway(input, sessionId);
        if (target === undefined || target.owner !== attempt.owner) {
          return yield* fail(input.server, "Start the sign-in again from the current session.");
        }
        const authorized = resolveGateway(input, sessionId).pipe(
          Effect.map(
            (current) =>
              current?.owner === target.owner &&
              NodeUtil.isDeepStrictEqual(current.target, target.target),
          ),
          Effect.orElseSucceed(() => false),
        );
        yield* target.oauth
          .complete(target.target, target.owner, input.callbackUrl, authorized)
          .pipe(Effect.mapError((error) => fail(input.server, error.detail)));
        if (gatewayAttempts.get(key) === attempt) gatewayAttempts.delete(key);
        yield* target.gateway.serverChanged(target.target);
        yield* reopen(input, target);
        return { signedInAt: DateTime.formatIso(yield* DateTime.now) };
      }
      const { providerThread, runtime } = yield* resolve(input);
      const mcpSignIn = runtime.mcpSignIn;
      if (mcpSignIn === undefined)
        return yield* fail(input.server, "This agent cannot sign in to MCP servers from CoCode.");
      yield* mcpSignIn.complete({
        providerThread,
        server: input.server,
        callbackUrl: input.callbackUrl,
      });
      return { signedInAt: DateTime.formatIso(yield* DateTime.now) };
    },
    (effect, input) =>
      effect.pipe(
        Effect.catch(toSignInError(input, `Couldn't finish the sign-in to ${input.server}.`)),
      ),
  );

  const configure = Effect.fn("McpSignIn.configure")(function* (
    input: McpServerSettingsInput,
    caller: { readonly environmentId: EnvironmentId; readonly sessionId: AuthSessionId },
  ): Effect.fn.Return<McpServerSettingsResult, ProviderMcpSignInError | ServerSettingsError> {
    const serverName = input.kind === "statuses" ? "MCP servers" : input.server;
    if (settings === undefined)
      return yield* fail(serverName, "MCP server settings are unavailable.");
    const projectId = input.projectId;
    if (
      projectId !== undefined &&
      (projects === undefined ||
        Option.isNone(
          yield* projects.get(projectId).pipe(Effect.orElseSucceed(() => Option.none())),
        ))
    ) {
      return yield* fail(serverName, "The selected project is unavailable.");
    }
    if (input.kind === "save") {
      yield* projectId === undefined
        ? settings.updateSettings({ mcpServers: { [input.server]: input.config } })
        : settings.updateProjectMcpServer(projectId, input.server, input.config);
      return { kind: "saved" };
    }
    if (gateway === undefined || oauth === undefined)
      return yield* fail(serverName, "Shared MCP sign-in is unavailable.");
    const account = yield* gateway.account;
    if (account === undefined)
      return yield* fail(
        serverName,
        "Link this environment to your CoCode account to use shared MCP sign-in.",
      );
    const config = yield* settings.getSettings;
    if (!config.mcpGatewayEnabled && input.kind !== "signOut")
      return yield* fail(serverName, "Turn on shared MCP sign-in in Labs.");
    const servers = resolveProjectSettings(config, projectId ?? null).settings.mcpServers;
    if (input.kind === "statuses") {
      const { servers: resolved } = yield* resolveMcpEnvironmentReferences(
        Object.entries(servers).flatMap(([name, { transport }]) =>
          transport.type === "http" ? [{ name, transport }] : [],
        ),
      );
      const statuses = yield* Effect.forEach(
        settingsSignInTargets(resolved, caller.environmentId, account.id),
        (target) =>
          oauth
            .holdsToken(target)
            .pipe(Effect.map((signedIn) => ({ server: target.name, signedIn }))),
        { concurrency: 4 },
      );
      return { kind: "statuses", servers: statuses };
    }
    const selected = servers[input.server];
    if (
      selected?.transport.type !== "http" ||
      (!selected.enabled && (input.kind === "start" || input.kind === "complete"))
    ) {
      return yield* fail(input.server, "Enable this HTTP MCP server before signing in.");
    }
    const { servers: resolved } = yield* resolveMcpEnvironmentReferences([
      { name: input.server, transport: selected.transport },
    ]);
    const [target] = settingsSignInTargets(resolved, caller.environmentId, account.id);
    if (target === undefined) {
      return yield* fail(
        input.server,
        "The MCP server needs a valid HTTPS or loopback HTTP address.",
      );
    }
    const owner = signInOwner(caller.sessionId, account.linkStamp, projectId ?? null);
    const authorized = Effect.gen(function* () {
      const liveAccount = yield* gateway.account;
      const liveSettings = yield* settings.getSettings;
      const liveServer = resolveProjectSettings(liveSettings, projectId ?? null).settings
        .mcpServers[input.server];
      return (
        liveSettings.mcpGatewayEnabled &&
        NodeUtil.isDeepStrictEqual(liveAccount, account) &&
        NodeUtil.isDeepStrictEqual(liveServer, selected)
      );
    }).pipe(Effect.orElseSucceed(() => false));
    const signInError = (error: McpClientOAuth.McpClientOAuthError) =>
      fail(input.server, error.detail);
    const kind = input.kind;
    switch (kind) {
      case "status":
        return { kind: "status", signedIn: yield* oauth.holdsToken(target) };
      case "start": {
        const { authorizationUrl } = yield* oauth
          .start(target, owner)
          .pipe(Effect.mapError(signInError));
        return { kind: "started", authorizationUrl };
      }
      case "complete":
        yield* oauth
          .complete(target, owner, input.callbackUrl, authorized)
          .pipe(Effect.mapError(signInError));
        yield* gateway.serverChanged(target);
        return { kind: "signedIn" };
      case "signOut":
        yield* oauth
          .signOut(target)
          .pipe(
            Effect.mapError(signInError),
            Effect.andThen(gateway.serverChanged(target)),
            Effect.uninterruptible,
          );
        return { kind: "signedOut" };
      default: {
        const unhandled: never = kind;
        return unhandled;
      }
    }
  });

  return McpSignIn.of({ start, complete, configure });
});

export const layer = Layer.effect(McpSignIn, make);
