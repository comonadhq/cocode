import {
  connectLoopbackRedirectUri,
  type ConnectAuthorizeRequest,
} from "@t3tools/shared/connectAuth";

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

export async function completeConnectCliAuthorization(
  request: ConnectAuthorizeRequest,
  session: AuthSessionTokens,
): Promise<string | null> {
  const relayUrl = resolveCloudPublicConfig().relayUrl;
  if (!relayUrl) return null;
  const response = await fetch(`${relayUrl}/cli/oauth/authorize`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      code_challenge: request.challenge,
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
      expires_in: session.expiresIn,
    }),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { code?: unknown };
  return typeof body.code === "string" && body.code
    ? connectLoopbackCallbackUrl(request, body.code)
    : null;
}

export async function approveDeviceLogin(
  userCode: string,
  session: AuthSessionTokens,
  deny = false,
): Promise<boolean> {
  const relayUrl = resolveCloudPublicConfig().relayUrl;
  if (!relayUrl) return false;
  const response = await fetch(`${relayUrl}/cli/device/approve`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      user_code: userCode,
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
      expires_in: session.expiresIn,
      ...(deny ? { deny: true } : {}),
    }),
  });
  return response.ok;
}
