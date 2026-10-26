import { useEffect, useState } from "react";

import { useAuth } from "./AuthProvider";

const INSTALL_URL = "https://code.comonad.co.uk/install.sh";

/** install.sh is a public bootstrap; the release feed needs the signed-in user's token. */
export function installCommand(accessToken: string | null, then: string): string {
  const token = accessToken ?? "<sign in first>";
  return `curl -fsSL ${INSTALL_URL} | COCODE_ACCESS_TOKEN=${token} sh && ~/.local/bin/cocode ${then}`;
}

export function useInstallCommand(then: string): string {
  const auth = useAuth();
  const [token, setToken] = useState<string | null>(null);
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
