import type { ReactNode } from "react";

import { AuthProvider, HostedSignInGate } from "../../auth/AuthProvider";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";

export default function BrowserManagedAuthShell({ children }: { readonly children: ReactNode }) {
  return (
    <AuthProvider>
      <ManagedRelayAuthProvider>
        <HostedSignInGate>{children}</HostedSignInGate>
      </ManagedRelayAuthProvider>
    </AuthProvider>
  );
}
