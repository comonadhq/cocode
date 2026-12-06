import type { AuthCallback } from "@cocode/shared/auth";
import type { ReactNode } from "react";

import { AuthProvider } from "../../auth/AuthProvider";
import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";

export default function ElectronManagedAuthShell({
  children,
  authReturn,
}: {
  readonly children: ReactNode;
  readonly authReturn: AuthCallback | null;
}) {
  return (
    <AuthProvider authReturn={authReturn}>
      <ManagedRelayAuthProvider>{children}</ManagedRelayAuthProvider>
    </AuthProvider>
  );
}
