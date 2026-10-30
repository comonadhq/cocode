import { useEffect, useState } from "react";

import { useAuth } from "./AuthProvider";

const INSTALL_URL = "https://code.comonad.co.uk/install.sh";

/** install.sh is a public bootstrap; the release feed needs the signed-in user's token. */
export function installCommand(accessToken: string | null, then: string): string {
  // Not runnable on purpose: downloads need a sign-in token.
  if (!accessToken) return `# Sign in at https://code.comonad.co.uk to get your install command`;
  const token = accessToken;
  return `curl -fsSL ${INSTALL_URL} | COCODE_ACCESS_TOKEN=${token} sh && ~/.local/bin/cocode ${then}`;
}

export function useInstallCommand(then: string): string {
  const auth = useAuth();
  const [token, setToken] = useState<string | null>(null);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Reads the Supabase access token, which the auth client holds outside React.
  useEffect(() => {
    let active = true;
    void auth.getToken().then((next) => {
      if (active) setToken(next);
    });
    return () => {
      active = false;
    };
  }, [auth]);
  return installCommand(token, then);
}
