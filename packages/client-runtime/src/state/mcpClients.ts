import {
  type AuthCreateMcpPatInput,
  type AuthMcpClient,
  type AuthSessionId,
  type EnvironmentId,
  WS_METHODS,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import type { Atom } from "effect/reactivity";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createEnvironmentCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const REQUEST_TIMEOUT_MS = 8_000;

const connectedAuthPost = Effect.fn("clientRuntime.state.mcpClientsConnectedAuthPost")(function* (
  environmentId: EnvironmentId,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (Option.isNone(prepared)) {
    return yield* new EnvironmentRpcUnavailableError({
      environmentId,
      message: "The environment is not connected.",
    });
  }
  return {
    prepared: prepared.value,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
    group: "auth" as const,
    method: "POST" as const,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };
});

export function createMcpClientEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:mcp-clients:list",
    tag: WS_METHODS.mcpClientsList,
    idleTtlMs: 30_000,
  });
  return {
    list,
    revoke: createEnvironmentCommand(runtime, {
      label: "environment-data:mcp-clients:revoke",
      execute: Effect.fn("clientRuntime.state.revokeMcpClient")(function* (
        sessionId: AuthSessionId,
        registry,
        environmentId,
      ) {
        const { revoked } = yield* executeAuthenticatedEnvironmentHttpRequest({
          ...(yield* connectedAuthPost(environmentId)),
          url: (urls) => urls.revokeClient(),
          request: ({ client, headers }) =>
            client.revokeClient({ headers, payload: { sessionId } }),
        });
        registry.refresh(list({ environmentId, input: {} }));
        return revoked;
      }),
    }),
    createToken: createEnvironmentCommand(runtime, {
      label: "environment-data:mcp-clients:create-token",
      execute: Effect.fn("clientRuntime.state.createMcpPat")(function* (
        input: AuthCreateMcpPatInput,
        registry,
        environmentId,
      ) {
        const created = yield* executeAuthenticatedEnvironmentHttpRequest({
          ...(yield* connectedAuthPost(environmentId)),
          url: (urls) => urls.createMcpPat(),
          request: ({ client, headers }) => client.createMcpPat({ headers, payload: input }),
        });
        registry.refresh(list({ environmentId, input: {} }));
        return created;
      }),
    }),
  };
}

interface McpClientGroup {
  readonly label: string;
  readonly clients: ReadonlyArray<AuthMcpClient>;
}

/** Sign-ins that share a label, in list order. Every client stays in exactly one group. */
export function groupMcpClientsByLabel(
  clients: ReadonlyArray<AuthMcpClient>,
): ReadonlyArray<McpClientGroup> {
  const groups = new Map<string, Array<AuthMcpClient>>();
  for (const client of clients) {
    const group = groups.get(client.label);
    if (group === undefined) groups.set(client.label, [client]);
    else group.push(client);
  }
  return Array.from(groups, ([label, grouped]) => ({ label, clients: grouped }));
}
