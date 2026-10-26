import { BRAND_HOST } from "@cocode/shared/brand";

/**
 * Only hosted deployments are gated; the desktop shell and `cocode serve`
 * UIs talk to a local server that has its own pairing auth.
 */
export function requiresSignInGate(hostname: string, desktopShell: boolean): boolean {
  if (desktopShell) return false;
  return (
    hostname === BRAND_HOST ||
    hostname.endsWith(`.${BRAND_HOST}`) ||
    hostname.endsWith(".vercel.app")
  );
}
