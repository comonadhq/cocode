import { BRAND_HOST } from "@cocode/shared/brand";

const HOSTED_SUBDOMAIN_SUFFIX = `.${BRAND_HOST}`;
const LOOPBACK_SIGN_IN_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

/**
 * Only hosted deployments are gated; the desktop shell and `cocode serve`
 * UIs talk to a local server that has its own pairing auth.
 */
export function requiresSignInGate(hostname: string, desktopShell: boolean): boolean {
  if (desktopShell) return false;
  return (
    hostname === BRAND_HOST ||
    hostname.endsWith(HOSTED_SUBDOMAIN_SUFFIX) ||
    hostname.endsWith(".vercel.app")
  );
}

const isOneLabelHostedSubdomain = (hostname: string): boolean => {
  if (!hostname.endsWith(HOSTED_SUBDOMAIN_SUFFIX)) return false;
  const label = hostname.slice(0, -HOSTED_SUBDOMAIN_SUFFIX.length);
  return label !== "" && !label.includes(".");
};

export function canStartGoogleSignIn(hostname: string, desktopShell: boolean): boolean {
  return (
    desktopShell ||
    hostname === BRAND_HOST ||
    LOOPBACK_SIGN_IN_HOSTS.has(hostname) ||
    isOneLabelHostedSubdomain(hostname)
  );
}
