import type { AuthCallback } from "@cocode/shared/auth";
import type { ReactNode } from "react";

import { AuthProvider, HostedSignInGate } from "../../auth/AuthProvider";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";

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
        <HostedSignInGate>{children}</HostedSignInGate>
      </ManagedRelayAuthProvider>
    </AuthProvider>
  );
}
