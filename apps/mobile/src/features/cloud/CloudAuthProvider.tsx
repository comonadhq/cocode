import { type ReactNode, useEffect, useRef } from "react";

import {
  cloudAccountService,
  createSupabaseAccountSource,
  deactivateCloudRelayAccount,
} from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";
import { SupabaseAuthProvider, useAuth } from "./supabaseAuth";

export { activateCloudRelayAccount, deactivateCloudRelayAccount } from "./cloudAccountService";

function CloudAuthBridge(props: { readonly children: ReactNode }) {
  const { authConfirmed, getToken, isLoaded, refreshToken, session } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const source = useRef(createSupabaseAccountSource());

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- gives the cloud account source the current Supabase token readers
  useEffect(() => {
    source.current.setTokenReader(() => getToken());
    source.current.setFreshTokenReader(() => refreshToken());
  }, [getToken, refreshToken]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- attaches the account source to the cloud account service until unmount
  useEffect(() => cloudAccountService.attach(source.current), []);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- pushes the loaded Supabase user to the cloud account service listeners
  useEffect(() => {
    if (!isLoaded) return;
    source.current.emit(
      session ? { id: session.user.id, token: session.access_token } : null,
      authConfirmed,
    );
  }, [authConfirmed, isLoaded, session]);

  return props.children;
}

const cloudConfig = resolveCloudPublicConfig();
const supabaseUrl = cloudConfig.supabase.url;
const publishableKey = cloudConfig.supabase.publishableKey;
const relayUrl = cloudConfig.relay.url;

if (!supabaseUrl || !publishableKey || !relayUrl) {
  deactivateCloudRelayAccount();
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (!supabaseUrl || !publishableKey || !relayUrl) {
    return props.children;
  }

  return (
    <SupabaseAuthProvider url={supabaseUrl} publishableKey={publishableKey}>
      <CloudAuthBridge>{props.children}</CloudAuthBridge>
    </SupabaseAuthProvider>
  );
}
