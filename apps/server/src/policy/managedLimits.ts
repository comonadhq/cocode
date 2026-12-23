import type { ServerAuthPolicy } from "@cocode/contracts/auth";
import { SERVER_EXIT_CODE_MANAGED_POLICY } from "@cocode/contracts/desktopBootstrap";
import type { ManagedPolicyClient, ManagedPolicyDocument } from "@cocode/contracts/managedPolicy";
import type { RelayManagedEndpointRuntimeConfig } from "@cocode/contracts/relay";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";

import { loopbackBindAddress } from "../auth/utils.ts";

type PolicyDocument = { readonly document: ManagedPolicyDocument | undefined };

export class ManagedPolicyRefusedError extends Schema.TaggedError<ManagedPolicyRefusedError>()(
  "ManagedPolicyRefusedError",
  {
    organization: Schema.String,
    action: Schema.String,
    detail: Schema.optionalKey(Schema.String),
  },
) {
  override readonly [Runtime.errorExitCode] = SERVER_EXIT_CODE_MANAGED_POLICY;

  override get message(): string {
    return `${this.organization}'s policy does not allow ${this.action}${
      this.detail === undefined ? "" : `, ${this.detail}`
    }.`;
  }
}

const CLIENT_AUTH_POLICY: Record<ManagedPolicyClient, ServerAuthPolicy> = {
  desktop: "desktop-managed-local",
  "local-browser": "loopback-browser",
  remote: "remote-reachable",
};

const AUTH_POLICY_ACTION: Record<ServerAuthPolicy, string> = {
  "desktop-managed-local": "the desktop app",
  "loopback-browser": "browsers on this machine",
  "remote-reachable": "remote clients",
  "unsafe-no-auth": "running without authentication",
};

/** Whether the server can run with `authPolicy`. Any policy rules out `unsafe-no-auth`. */
function allowsAuthPolicy(policy: PolicyDocument, authPolicy: ServerAuthPolicy): boolean {
  if (policy.document === undefined) return true;
  if (authPolicy === "unsafe-no-auth") return false;
  const clients = policy.document.limits?.clients;
  return (
    clients === undefined || clients.some((client) => CLIENT_AUTH_POLICY[client] === authPolicy)
  );
}

/** Whether anything off this machine can pair, by LAN, Tailscale or a pairing link. */
export const allowsRemoteClients = (policy: PolicyDocument) =>
  allowsAuthPolicy(policy, "remote-reachable");

/** CoCode Connect lets remote clients in, so a policy without `remote` turns it off too. */
export const allowsConnect = (policy: PolicyDocument) =>
  policy.document?.limits?.connect !== false && allowsRemoteClients(policy);

const refuse = (policy: PolicyDocument, action: string, detail?: string) =>
  new ManagedPolicyRefusedError({
    organization: policy.document?.organization ?? "Your organization",
    action,
    ...(detail === undefined ? {} : { detail }),
  });

export const refuseConnect = (policy: PolicyDocument) => refuse(policy, "CoCode Connect");

/** Drops a managed tunnel config when policy turns CoCode Connect off. */
export const managedEndpointConfigAllowedBy = (
  policy: PolicyDocument,
  config: RelayManagedEndpointRuntimeConfig | null,
): RelayManagedEndpointRuntimeConfig | null =>
  config !== null && !allowsConnect(policy) ? null : config;

export const refuseRemoteClients = (policy: PolicyDocument, detail?: string) =>
  refuse(policy, AUTH_POLICY_ACTION["remote-reachable"], detail);

/**
 * Fails when the server can accept clients the policy leaves out, else returns the address to
 * bind. It runs before the server binds, so a refused configuration never listens.
 */
export const checkServerReachability = Effect.fn("managedLimits.checkServerReachability")(
  function* (
    policy: PolicyDocument,
    input: {
      readonly authPolicy: ServerAuthPolicy;
      readonly host: string | undefined;
      readonly tailscaleServeEnabled: boolean;
      readonly privateNetworkOnly?: boolean | undefined;
    },
  ) {
    const cannotListen = () =>
      refuseRemoteClients(
        policy,
        input.privateNetworkOnly === true
          ? "so the background service cannot listen on private networks; set COCODE_HOST=127.0.0.1 in its service.env"
          : `so the server cannot listen on ${input.host === "" ? "every interface" : (input.host ?? "this host")}`,
      );
    if (!allowsAuthPolicy(policy, input.authPolicy)) {
      return yield* input.authPolicy === "remote-reachable"
        ? cannotListen()
        : refuse(policy, AUTH_POLICY_ACTION[input.authPolicy]);
    }
    if (allowsRemoteClients(policy)) return input.host ?? "127.0.0.1";
    if (input.tailscaleServeEnabled) {
      return yield* refuseRemoteClients(policy, "so Tailscale Serve cannot be turned on");
    }
    return loopbackBindAddress(input.host) ?? (yield* cannotListen());
  },
);
