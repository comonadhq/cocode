import type { AuthCallback } from "@cocode/shared/auth";
import type { ReactNode } from "react";

import { AuthProvider, HostedSignInGate } from "../../auth/AuthProvider";
import { requiresSignInGate } from "../../auth/signInGate";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { isElectron } from "../../env";

export default function BrowserManagedAuthShell({
  children,
  authReturn,
}: {
  readonly children: ReactNode;
  readonly authReturn: AuthCallback | null;
}) {
  return (
    <AuthProvider authReturn={authReturn}>
      <ManagedRelayAuthProvider>
        {requiresSignInGate(window.location.hostname, isElectron) ? (
          <HostedSignInGate>{children}</HostedSignInGate>
        ) : (
          children
        )}
      </ManagedRelayAuthProvider>
    </AuthProvider>
  );
}
