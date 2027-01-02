import type { AuthAccessTokenResult, AuthClientMetadata } from "@cocode/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";

export interface ConnectRenewalRequest {
  /** The device's last CoCode Connect session token, even an expired one. */
  readonly accessToken: string;
  /** Proves the device's account sign-in is live. */
  readonly accountToken: string;
  readonly proofKeyThumbprint: string;
  readonly consumeProof: Effect.Effect<
    void,
    EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
  >;
  readonly requestMetadata: AuthClientMetadata;
}

/**
 * Lets a device CoCode Connect approved in again while CoCode Connect is out. Refuses everyone unless
 * `cloud/ConnectRenewal.ts` is provided.
 */
export class ConnectRenewal extends Context.Reference<{
  readonly renew: (
    request: ConnectRenewalRequest,
  ) => Effect.Effect<
    AuthAccessTokenResult,
    | EnvironmentAuth.ServerAuthInvalidCredentialError
    | EnvironmentAuth.ServerAuthInvalidRequestError
    | EnvironmentAuth.ServerAuthConnectApprovalPendingError
    | EnvironmentAuth.ServerAuthInternalError
  >;
}>("cocode/auth/ConnectRenewal", {
  defaultValue: () => ({
    renew: () => Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
  }),
}) {}
