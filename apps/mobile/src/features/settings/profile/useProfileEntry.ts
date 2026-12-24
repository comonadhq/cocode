import { accountIdentity, signInPhase } from "@cocode/client-runtime/relay";

import { useAuth } from "../../cloud/supabaseAuth";

export function useProfileEntry() {
  const { isLoaded, authConfirmed, session } = useAuth();
  const user = session?.user;
  const phase = signInPhase({ isLoaded, authConfirmed, user });
  return {
    phase,
    email: accountIdentity(user)?.email ?? null,
    opensSignIn: phase === "signed-out",
  };
}
