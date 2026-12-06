import * as NodeUtil from "node:util";
import type {
  McpHttpTransport,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@cocode/contracts";
import type {
  McpProviderSessionConfig,
  McpProviderSessionTools,
} from "@cocode/provider-core/server/mcpSession";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Digest from "effect/crypto/Digest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_LINKED_USER_ID,
  CLOUD_LINK_REVOKED,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
} from "../cloud/config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";
import { agentTools, resolveAgentTools } from "./resolveAgentTools.ts";

export const MCP_GATEWAY_PATH_PREFIX = "/mcp/up/";

interface EnvironmentAccount {
  readonly id: string;
  readonly linkStamp: string;
}

interface Candidate {
  readonly upstream: McpClientOAuth.McpOAuthServer;
  readonly configuredTransport: McpHttpTransport;
  readonly sessionIds: Set<string>;
  ended: Deferred.Deferred<void>;
  signInRequired: boolean;
}

interface ThreadBinding {
  readonly credentialId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly account: EnvironmentAccount;
  readonly candidates: ReadonlyMap<string, Candidate>;
  readonly routed: ReadonlySet<string>;
}

interface RouteInput {
  readonly enabled: boolean;
  readonly credential: McpProviderSessionConfig;
  readonly tools: McpProviderSessionTools;
  readonly configuredTools: McpProviderSessionTools;
}

interface GatewayRoute {
  readonly upstream: McpClientOAuth.McpOAuthServer;
  readonly ended: Effect.Effect<void>;
  readonly active: Effect.Effect<boolean>;
  readonly ownsSession: (sessionId: string) => boolean;
  readonly claimSession: (sessionId: string) => void;
  readonly dropSession: (sessionId: string) => void;
  readonly setSignInRequired: (required: boolean) => boolean;
}

export class McpGateway extends Context.Service<
  McpGateway,
  {
    readonly account: Effect.Effect<EnvironmentAccount | undefined>;
    readonly route: (input: RouteInput) => Effect.Effect<McpProviderSessionTools>;
    readonly signInTarget: (
      credential: McpProviderSessionConfig,
      name: string,
    ) => Effect.Effect<McpClientOAuth.McpOAuthServer | undefined>;
    readonly upstream: (
      scope: McpThreadInvocationScope,
      name: string,
    ) => Effect.Effect<GatewayRoute | undefined>;
    readonly signInRequired: (
      credential: McpProviderSessionConfig,
      name: string,
    ) => Effect.Effect<boolean>;
    readonly routes: (credential: McpProviderSessionConfig, name: string) => Effect.Effect<boolean>;
    readonly forgetThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly suspendCredential: (threadId: ThreadId, credentialId: string) => Effect.Effect<void>;
    readonly revokeCredential: (credentialId: string) => Effect.Effect<void>;
    readonly settingsChanged: Effect.Effect<void>;
    readonly serverChanged: (upstream: McpClientOAuth.McpOAuthServer) => Effect.Effect<void>;
  }
>()("cocode/mcp/McpGateway") {}

const withoutOAuthSecret = (server: ResolvedMcpServer): ResolvedMcpServer => {
  const transport = server.transport;
  if (transport.type !== "http" || transport.oauth?.clientSecret === undefined) return server;
  const { clientSecret: _secret, ...oauth } = transport.oauth;
  return { ...server, transport: { ...transport, oauth } };
};

const make = Effect.gen(function* () {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const digest = yield* Digest.Digest;
  const bindings = new Map<ThreadId, ThreadBinding>();
  const credentialOwners = new Map<
    ThreadId,
    { readonly credentialId: string; readonly account?: EnvironmentAccount | undefined }
  >();

  const account = Effect.gen(function* () {
    if (!ManagedLimits.allowsConnect(policy)) return undefined;
    const [account, link, revoked] = yield* Effect.all(
      [
        secrets.get(CLOUD_LINKED_USER_ID),
        secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
        secrets.get(CLOUD_LINK_REVOKED),
      ],
      { concurrency: "unbounded" },
    );
    if (Option.isNone(account) || Option.isNone(link) || Option.isSome(revoked)) return undefined;
    const id = new TextDecoder().decode(account.value).trim();
    if (id.length === 0 || link.value.length === 0) return undefined;
    return { id, linkStamp: yield* digest.digestHex(Digest.sha256, link.value) };
  }).pipe(Effect.orElseSucceed(() => undefined));

  const retire = Effect.fn("McpGateway.retire")(function* (
    threadId: ThreadId,
    binding: ThreadBinding,
  ) {
    if (bindings.get(threadId) !== binding) return;
    bindings.delete(threadId);
    yield* Effect.forEach(
      binding.candidates.values(),
      (candidate) => Deferred.succeed(candidate.ended, undefined),
      { discard: true },
    );
  }, Effect.uninterruptible);

  const route = Effect.fn("McpGateway.route")(function* (input: RouteInput) {
    const { credential, tools, configuredTools } = input;
    const { threadId, providerSessionId, providerInstanceId, environmentId } = credential;
    const previousOwner = credentialOwners.get(threadId);
    const current =
      input.enabled || previousOwner?.credentialId !== providerSessionId
        ? yield* account
        : previousOwner.account;
    const owner =
      previousOwner?.credentialId === providerSessionId
        ? previousOwner
        : { credentialId: providerSessionId, account: current };
    credentialOwners.set(threadId, owner);
    const previous = bindings.get(threadId);
    const servers = tools.servers.map(withoutOAuthSecret);
    if (
      !input.enabled ||
      current === undefined ||
      !NodeUtil.isDeepStrictEqual(current, owner.account)
    ) {
      if (previous !== undefined) yield* retire(threadId, previous);
      return agentTools(servers, tools.disabledSkills);
    }
    const configured = new Map(
      configuredTools.servers.map((server) => [server.name, server.transport]),
    );
    const candidates = new Map<string, Candidate>();
    const routed = new Set<string>();
    for (const [index, server] of tools.servers.entries()) {
      const configuredTransport = configured.get(server.name);
      if (
        server.transport.type !== "http" ||
        configuredTransport?.type !== "http" ||
        parseCredentialDestination(server.transport.url) === undefined
      )
        continue;
      const upstream = {
        ...server,
        transport: server.transport,
        environmentId,
        accountId: current.id,
      };
      candidates.set(server.name, {
        upstream,
        configuredTransport,
        ended: yield* Deferred.make<void>(),
        sessionIds: new Set(),
        signInRequired: false,
      });
      if (!(yield* oauth.holdsToken(upstream))) continue;
      routed.add(server.name);
      servers[index] = {
        name: server.name,
        transport: {
          type: "http",
          url: `${credential.endpoint}/up/${server.name}`,
          headers: [
            { name: "Authorization", value: credential.authorizationHeader, sensitive: true },
          ],
        },
      };
    }
    const same =
      previous?.credentialId === providerSessionId &&
      previous.providerInstanceId === providerInstanceId &&
      NodeUtil.isDeepStrictEqual(previous.routed, routed) &&
      previous.candidates.size === candidates.size &&
      [...candidates].every(([name, candidate]) => {
        const known = previous.candidates.get(name);
        return (
          NodeUtil.isDeepStrictEqual(known?.upstream, candidate.upstream) &&
          NodeUtil.isDeepStrictEqual(known?.configuredTransport, candidate.configuredTransport)
        );
      });
    if (!same && credentialOwners.get(threadId) === owner) {
      if (previous !== undefined) yield* retire(threadId, previous);
      if (credentialOwners.get(threadId) === owner) {
        bindings.set(threadId, {
          credentialId: providerSessionId,
          providerInstanceId,
          account: current,
          candidates,
          routed,
        });
      }
    }
    return agentTools(servers, tools.disabledSkills);
  });

  const allowed = Effect.fn("McpGateway.allowed")(
    function* (threadId: ThreadId, binding: ThreadBinding, candidate: Candidate) {
      if (bindings.get(threadId) !== binding) return false;
      const current = yield* account;
      if (!NodeUtil.isDeepStrictEqual(current, binding.account)) {
        yield* retire(threadId, binding);
        return false;
      }
      const config = yield* settings.getSettings;
      if (!config.mcpGatewayEnabled) return false;
      const thread = yield* projections.getThreadShell(threadId);
      if (thread === null || thread.deletedAt !== null || thread.linkOrigin !== undefined)
        return false;
      const server = resolveAgentTools(config, thread.projectId, thread.toolOverrides).servers.find(
        ({ name }) => name === candidate.upstream.name,
      );
      return (
        NodeUtil.isDeepStrictEqual(server?.transport, candidate.configuredTransport) &&
        bindings.get(threadId) === binding
      );
    },
    Effect.orElseSucceed(() => false),
  );

  const selection = Effect.fn("McpGateway.selection")(function* (
    threadId: ThreadId,
    credentialId: string,
    providerInstanceId: ProviderInstanceId,
    name: string,
  ) {
    const binding = bindings.get(threadId);
    if (binding?.credentialId !== credentialId || binding.providerInstanceId !== providerInstanceId)
      return undefined;
    const candidate = binding.candidates.get(name);
    if (candidate === undefined || !(yield* allowed(threadId, binding, candidate)))
      return undefined;
    return { binding, candidate };
  });
  const credentialSelection = (credential: McpProviderSessionConfig, name: string) =>
    selection(
      credential.threadId,
      credential.providerSessionId,
      credential.providerInstanceId,
      name,
    );

  const renew = Effect.fn("McpGateway.renew")(function* (candidate: Candidate) {
    const ended = candidate.ended;
    candidate.ended = yield* Deferred.make<void>();
    candidate.sessionIds.clear();
    yield* Deferred.succeed(ended, undefined);
  }, Effect.uninterruptible);

  return McpGateway.of({
    account,
    route,
    signInTarget: Effect.fn("McpGateway.signInTarget")(function* (credential, name) {
      return (yield* credentialSelection(credential, name))?.candidate.upstream;
    }),
    routes: Effect.fn("McpGateway.routes")(function* (credential, name) {
      return (yield* credentialSelection(credential, name))?.binding.routed.has(name) ?? false;
    }),
    signInRequired: Effect.fn("McpGateway.signInRequired")(function* (credential, name) {
      return (yield* credentialSelection(credential, name))?.candidate.signInRequired ?? false;
    }),
    upstream: Effect.fn("McpGateway.upstream")(function* ({ thread, environmentId }, name) {
      const match = yield* selection(
        thread.threadId,
        thread.providerSessionId,
        thread.providerInstanceId,
        name,
      );
      if (
        match === undefined ||
        !match.binding.routed.has(name) ||
        match.candidate.upstream.environmentId !== environmentId
      )
        return undefined;
      const { binding, candidate } = match;
      const ended = candidate.ended;
      return {
        upstream: candidate.upstream,
        ended: Deferred.await(ended),
        active: allowed(thread.threadId, binding, candidate).pipe(
          Effect.flatMap((valid) =>
            valid
              ? Deferred.isDone(ended).pipe(Effect.map((done) => !done))
              : Effect.succeed(false),
          ),
        ),
        ownsSession: (id) => candidate.sessionIds.has(id),
        claimSession: (id) => void candidate.sessionIds.add(id),
        dropSession: (id) => void candidate.sessionIds.delete(id),
        setSignInRequired: (required) => {
          const changed = required !== candidate.signInRequired;
          candidate.signInRequired = required;
          return changed;
        },
      };
    }),
    forgetThread: Effect.fn("McpGateway.forgetThread")(function* (threadId) {
      credentialOwners.delete(threadId);
      const binding = bindings.get(threadId);
      if (binding !== undefined) yield* retire(threadId, binding);
    }, Effect.uninterruptible),
    suspendCredential: Effect.fn("McpGateway.suspendCredential")(
      function* (threadId, credentialId) {
        const binding = bindings.get(threadId);
        if (binding?.credentialId === credentialId) yield* retire(threadId, binding);
      },
    ),
    revokeCredential: Effect.fn("McpGateway.revokeCredential")(function* (credentialId) {
      for (const [threadId, owner] of credentialOwners) {
        if (owner.credentialId !== credentialId) continue;
        credentialOwners.delete(threadId);
        const binding = bindings.get(threadId);
        if (binding?.credentialId === credentialId) yield* retire(threadId, binding);
      }
    }, Effect.uninterruptible),
    settingsChanged: Effect.gen(function* () {
      for (const [threadId, binding] of bindings) {
        for (const candidate of binding.candidates.values()) {
          if (!(yield* allowed(threadId, binding, candidate))) yield* renew(candidate);
        }
      }
    }),
    serverChanged: Effect.fn("McpGateway.serverChanged")(function* (upstream) {
      const identity = McpClientOAuth.grantIdentity(upstream);
      for (const binding of bindings.values()) {
        const candidate = binding.candidates.get(upstream.name);
        if (
          candidate !== undefined &&
          McpClientOAuth.grantIdentity(candidate.upstream) === identity
        )
          yield* renew(candidate);
      }
    }),
  });
});

export const layer = Layer.effect(McpGateway, make);
