import { RelayApi, type RelayMcpClientEnvironmentSnapshot } from "@cocode/contracts/relay";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { type AsyncResult, Atom } from "effect/reactivity";

import * as ManagedRelay from "./managedRelay.ts";
import { type ManagedRelaySessionError, requireClerkToken } from "./managedRelayState.ts";

export type McpClientsMirrorError = ManagedRelay.ManagedRelayClientError | ManagedRelaySessionError;

export const listMcpClientsMirror = Effect.fn("McpClientsMirror.list")(function* (input: {
  readonly relayUrl: string;
  readonly clerkToken: string;
}) {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (relayUrl === null) {
    return yield* new ManagedRelay.ManagedRelayUrlInvalidError({ relayUrl: input.relayUrl });
  }
  const listMcpClients = yield* HttpApiClient.endpoint(RelayApi, {
    group: "client",
    endpoint: "listMcpClients",
    httpClient: yield* HttpClient.HttpClient,
    baseUrl: relayUrl,
  });
  return yield* listMcpClients({ headers: ManagedRelay.bearerHeaders(input.clerkToken) }).pipe(
    Effect.map((response) => response.environments),
    Effect.mapError(ManagedRelay.relayRequestError("list relay MCP client snapshots")),
    ManagedRelay.timeoutRelayRequest("Relay MCP client listing"),
  );
});

export function createMcpClientsMirrorAtom<R, E>(
  runtime: Atom.AtomRuntime<ManagedRelay.ManagedRelayClient | HttpClient.HttpClient | R, E>,
): (
  accountId: string,
) => Atom.Atom<
  AsyncResult.AsyncResult<
    ReadonlyArray<RelayMcpClientEnvironmentSnapshot>,
    McpClientsMirrorError | E
  >
> {
  return Atom.family((accountId: string) =>
    runtime
      .atom((get) =>
        Effect.gen(function* () {
          const clerkToken = yield* requireClerkToken(get, accountId);
          const relay = yield* ManagedRelay.ManagedRelayClient;
          return yield* listMcpClientsMirror({ relayUrl: relay.relayUrl, clerkToken });
        }),
      )
      .pipe(
        Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
        Atom.setIdleTTL(30_000),
        Atom.withLabel(`managed-relay:mcp-clients:${accountId}`),
      ),
  );
}

export type OutsideAgentsSource =
  | { readonly _tag: "Live" }
  | { readonly _tag: "Mirror"; readonly snapshot: RelayMcpClientEnvironmentSnapshot }
  | { readonly _tag: "NotConnected" }
  | { readonly _tag: "UpdateRequired" }
  | { readonly _tag: "NoAccess" };

export function selectOutsideAgentsSource(input: {
  readonly connected: boolean;
  readonly listsAgents: boolean;
  readonly canRead: boolean;
  readonly mirror: RelayMcpClientEnvironmentSnapshot | undefined;
}): OutsideAgentsSource {
  if (input.connected && input.listsAgents && input.canRead) return { _tag: "Live" };
  if (input.mirror !== undefined) return { _tag: "Mirror", snapshot: input.mirror };
  if (!input.connected) return { _tag: "NotConnected" };
  return input.listsAgents ? { _tag: "NoAccess" } : { _tag: "UpdateRequired" };
}
