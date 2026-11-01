import {
  connectLoopbackRedirectUri,
  type ConnectAuthorizeRequest,
} from "@cocode/shared/connectAuth";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AuthSessionTokens } from "../auth/AuthProvider";
import { isHostedStaticApp } from "../hostedPairing";
import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./publicConfig";

export function connectCliAuthRoutesEnabled(): boolean {
  return isHostedStaticApp() && hasCloudPublicConfig();
}

export function connectCliSignInRedirectUrl(
  _request: ConnectAuthorizeRequest,
  currentHref: string,
): string {
  return currentHref;
}

function connectLoopbackCallbackUrl(request: ConnectAuthorizeRequest, code: string): string {
  const callback = new URL(connectLoopbackRedirectUri(request.loopbackPort));
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", request.state);
  return callback.toString();
}

export type DeviceDecision = "approve" | "deny";

export type CliApprovalFailure = "expired" | "not_accepted" | "unavailable" | "sign_in";

type CliApprovalRejection = { readonly ok: false; readonly reason: CliApprovalFailure };

export type DeviceDecisionResult = { readonly ok: true } | CliApprovalRejection;

export type ConnectAuthorizationResult =
  | { readonly ok: true; readonly callbackUrl: string }
  | CliApprovalRejection;

type RelayReply = { readonly ok: true; readonly body: unknown } | CliApprovalRejection;

const decodeLoopbackCode = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.NonEmptyString }),
);
const decodeRelayError = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

function relayRejectReason(status: number, body: unknown): CliApprovalFailure {
  if (status === 401) return "sign_in";
  if (status >= 500) return "unavailable";
  const error = Option.getOrUndefined(decodeRelayError(body))?.error;
  if (error === "expired_token") return "expired";
  if (error === "slow_down") return "unavailable";
  return "not_accepted";
}

async function postSessionToRelay(
  path: string,
  session: AuthSessionTokens,
  fields: Readonly<Record<string, unknown>>,
): Promise<RelayReply> {
  const relayUrl = resolveCloudPublicConfig().relayUrl;
  if (!relayUrl) return { ok: false, reason: "unavailable" };
  try {
    const response = await fetch(`${relayUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...fields,
        access_token: session.accessToken,
        refresh_token: session.refreshToken,
        expires_in: session.expiresIn,
      }),
    });
    const body: unknown = await response.json().catch(() => null);
    return response.ok
      ? { ok: true, body }
      : { ok: false, reason: relayRejectReason(response.status, body) };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export async function completeConnectCliAuthorization(
  request: ConnectAuthorizeRequest,
  session: AuthSessionTokens,
): Promise<ConnectAuthorizationResult> {
  const reply = await postSessionToRelay("/cli/oauth/authorize", session, {
    code_challenge: request.challenge,
  });
  if (!reply.ok) return reply;
  return Option.match(decodeLoopbackCode(reply.body), {
    onNone: (): ConnectAuthorizationResult => ({ ok: false, reason: "unavailable" }),
    onSome: ({ code }): ConnectAuthorizationResult => ({
      ok: true,
      callbackUrl: connectLoopbackCallbackUrl(request, code),
    }),
  });
}

export async function submitDeviceDecision(
  userCode: string,
  session: AuthSessionTokens,
  decision: DeviceDecision,
): Promise<DeviceDecisionResult> {
  const reply = await postSessionToRelay("/cli/device/approve", session, {
    user_code: userCode,
    ...(decision === "deny" ? { deny: true } : {}),
  });
  return reply.ok ? { ok: true } : reply;
}
