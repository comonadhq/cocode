import {
  type AuthCreatePairingCredentialInput,
  type AuthMcpClientAccess,
  type AuthPairingCredentialResult,
  mcpClientScopes,
} from "@cocode/contracts/auth";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createEnvironmentCommand } from "./runtime.ts";

const MINT_TIMEOUT_MS = 8_000;
const PEER_LINK_PAIRING_CODE_LABEL = "CoCode link";
const MCP_APPROVAL_CODE_LABEL = "App sign-in";

interface PairingCodeRequest {
  readonly access: AuthMcpClientAccess;
  readonly label: string;
  readonly purpose: "peer-link" | "agent";
}

/** Minting failed; the user can still paste a code from the other environment. */
export class PeerPairingCodeError extends Schema.TaggedError<PeerPairingCodeError>()(
  "PeerPairingCodeError",
  {
    reason: Schema.Literals(["not_allowed", "unavailable"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.reason === "not_allowed"
      ? "Your session there cannot create pairing codes. Paste a code from there instead."
      : "Could not get a pairing code from there. Paste a code from there instead.";
  }
}

const mintPairingCredential = Effect.fn("clientRuntime.state.mintPairingCredential")(function* (
  prepared: PreparedConnection,
  payload: AuthCreatePairingCredentialInput,
): Effect.fn.Return<AuthPairingCredentialResult, PeerPairingCodeError, HttpClient.HttpClient> {
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    prepared,
    signer,
    remoteAuthorization,
    group: "auth",
    method: "POST",
    url: (urls) => urls.pairingCredential(),
    timeoutMs: MINT_TIMEOUT_MS,
    request: ({ client, headers }) => client.pairingCredential({ headers, payload }),
  }).pipe(
    Effect.mapError(
      (cause) =>
        new PeerPairingCodeError({
          reason:
            cause._tag === "EnvironmentScopeRequiredError" ||
            cause._tag === "EnvironmentOperationForbiddenError"
              ? "not_allowed"
              : "unavailable",
          cause,
        }),
    ),
  );
});

const mintPeerPairingCode = Effect.fn("clientRuntime.state.mintPeerPairingCode")(function* (
  prepared: PreparedConnection,
  { access, label, purpose }: PairingCodeRequest,
): Effect.fn.Return<string, PeerPairingCodeError, HttpClient.HttpClient> {
  if (purpose === "peer-link" && prepared.descriptor?.capabilities.peerLinkPairingCodes !== true) {
    return yield* new PeerPairingCodeError({
      reason: "unavailable",
      cause: "The environment does not issue peer-link pairing codes.",
    });
  }
  const minted = yield* mintPairingCredential(
    prepared,
    purpose === "peer-link"
      ? { label, purpose, access }
      : { label, scopes: mcpClientScopes(access) },
  );
  if (purpose === "peer-link" && (minted.purpose !== purpose || minted.access !== access)) {
    return yield* new PeerPairingCodeError({
      reason: "unavailable",
      cause: "The environment did not return a scoped link code.",
    });
  }
  return minted.credential;
});

/**
 * Mints a code on the environment it runs in. Each run mints its own: a code
 * is one-use, so two overlapping answers must never share one.
 */
export function createPeerPairingCodeCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  return createEnvironmentCommand(runtime, {
    label: "environment-data:peer-pairing-code:mint",
    execute: Effect.fn(function* (input: AuthMcpClientAccess | PairingCodeRequest) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const prepared = yield* SubscriptionRef.get(supervisor.prepared);
      if (Option.isNone(prepared)) {
        return yield* new PeerPairingCodeError({
          reason: "unavailable",
          cause: "The environment is not connected.",
        });
      }
      const request: PairingCodeRequest =
        typeof input === "string"
          ? { access: input, label: PEER_LINK_PAIRING_CODE_LABEL, purpose: "peer-link" }
          : input;
      return yield* mintPeerPairingCode(prepared.value, request);
    }),
  });
}

/**
 * Mints a hidden code that approves one app's sign-in at `access`, and only that. Servers
 * without `mcpApprovalCodes` ignore the level, so check the capability first.
 */
export function createMcpApprovalCodeCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
) {
  return createEnvironmentCommand(runtime, {
    label: "environment-data:mcp-approval-code:mint",
    execute: Effect.fn(function* (access: AuthMcpClientAccess) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const prepared = yield* SubscriptionRef.get(supervisor.prepared);
      if (Option.isNone(prepared)) {
        return yield* new PeerPairingCodeError({
          reason: "unavailable",
          cause: "The environment is not connected.",
        });
      }
      return yield* mintPairingCredential(prepared.value, {
        label: MCP_APPROVAL_CODE_LABEL,
        access,
      });
    }),
  });
}
