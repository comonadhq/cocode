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
  const { getToken, isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const source = useRef(createSupabaseAccountSource());

  useEffect(() => {
    source.current.setTokenReader(() => getToken());
  }, [getToken]);

  useEffect(() => cloudAccountService.attach(source.current), []);

  useEffect(() => {
    if (!isLoaded) return;
    source.current.emit(isSignedIn && userId ? { id: userId } : null);
  }, [isLoaded, isSignedIn, userId]);

  return props.children;
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  const config = resolveCloudPublicConfig();
  const supabaseUrl = config.supabase.url;
  const publishableKey = config.supabase.publishableKey;
  const relayUrl = config.relay.url;

  useEffect(() => {
    if (!supabaseUrl || !publishableKey || !relayUrl) {
      deactivateCloudRelayAccount();
    }
  }, [publishableKey, relayUrl, supabaseUrl]);

  if (!supabaseUrl || !publishableKey || !relayUrl) {
    return props.children;
  }

  return (
    <SupabaseAuthProvider url={supabaseUrl} publishableKey={publishableKey}>
      <CloudAuthBridge>{props.children}</CloudAuthBridge>
    </SupabaseAuthProvider>
  );
}
