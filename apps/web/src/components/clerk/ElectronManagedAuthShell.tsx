import type { ReactNode } from "react";

import { AuthProvider } from "../../auth/AuthProvider";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";

export default function ElectronManagedAuthShell({ children }: { readonly children: ReactNode }) {
  return (
    <AuthProvider>
      <ManagedRelayAuthProvider>{children}</ManagedRelayAuthProvider>
    </AuthProvider>
  );
}
