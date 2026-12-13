import type {
  EnvironmentCloudLinkStateResult,
  EnvironmentConnectReachability,
} from "@cocode/contracts";
import type {
  RelayManagedEndpoint,
  RelayManagedEndpointProviderKind,
} from "@cocode/contracts/relay";
import { parseUrl } from "@cocode/shared/url";

// Require managed discovery: stale tunnel config after a publish-only switch causes endpoint_provider_not_managed.
export function isManagedTunnelActive(
  linkState: EnvironmentCloudLinkStateResult,
  relayProviderKind: RelayManagedEndpointProviderKind | undefined,
) {
  const localManagedTunnel = linkState.managedTunnelActive ?? linkState.linked;
  return (
    linkState.linkRevoked !== true &&
    localManagedTunnel &&
    (relayProviderKind === undefined || relayProviderKind === "cloudflare_tunnel")
  );
}

/**
 * Whether reaching `desired` links or relinks the environment, which needs `relay:configure`.
 * Unlinking and preference changes on the current link only need `relay:write`.
 */
export function cloudChangeReplacesLink(
  linkState: EnvironmentCloudLinkStateResult,
  relayProviderKind: RelayManagedEndpointProviderKind | undefined,
  desired: { readonly managedTunnel: boolean; readonly publish: boolean },
) {
  return (
    (desired.managedTunnel || desired.publish) &&
    (!linkState.linked ||
      linkState.linkRevoked === true ||
      isManagedTunnelActive(linkState, relayProviderKind) !== desired.managedTunnel)
  );
}

// The URL ends up in commands people paste into a shell, so only plain DNS names pass.
const TUNNEL_HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/**
 * An environment's MCP URL on its CoCode Connect tunnel, or null. This machine reports its own
 * tunnel hostname; a saved machine's comes from CoCode Connect, and only a tunnel counts there,
 * since a publish-only link registers its local address as `manual`.
 */
export function cocodeConnectMcpUrl(input: {
  readonly thisMachine: boolean;
  readonly tunnelHostname: string | undefined;
  readonly relayEndpoint: RelayManagedEndpoint | undefined;
}): string | null {
  const url = input.thisMachine
    ? parseUrl(`https://${input.tunnelHostname ?? ""}`)
    : input.relayEndpoint?.providerKind === "cloudflare_tunnel"
      ? parseUrl(input.relayEndpoint.httpBaseUrl)
      : null;
  return url?.protocol === "https:" && TUNNEL_HOSTNAME.test(url.hostname)
    ? `${url.origin}/mcp`
    : null;
}

/** Where CoCode Connect can be turned on for an environment: from here, only by policy, or on its host. */
export type CoCodeConnectTurnOn =
  | { readonly kind: "here" }
  | { readonly kind: "policy"; readonly reason: string }
  | { readonly kind: "on-host" };

/**
 * Settings and the MCP wizard share this, so a Turn on control shows only where linking works.
 * `linkableHere` is the environment's own answer for this session (its link state).
 */
export function resolveCoCodeConnectTurnOn(input: {
  readonly linkableHere: boolean;
  readonly cloudConfigured: boolean;
  readonly canReadRelay: boolean;
  readonly canWriteRelay: boolean;
  readonly connectDenial: string | undefined;
}): CoCodeConnectTurnOn {
  if (input.connectDenial !== undefined) return { kind: "policy", reason: input.connectDenial };
  return input.linkableHere && input.cloudConfigured && input.canReadRelay && input.canWriteRelay
    ? { kind: "here" }
    : { kind: "on-host" };
}

/**
 * What a failed check request leaves: `prior` is the link state from before it, `latest` a read
 * after it (null when unread). The server may still have checked, so a result newer than `prior`
 * counts. Otherwise only a later server check does; with nothing read at all, only a retry does.
 */
export function afterFailedCheck(
  prior: EnvironmentCloudLinkStateResult | null,
  latest: EnvironmentCloudLinkStateResult | null,
): { readonly result: EnvironmentConnectReachability | null; readonly since: string | null } {
  const fresh = latest?.reachability;
  const known = prior?.reachability;
  if (
    fresh !== undefined &&
    prior !== null &&
    (known === undefined || fresh.checkedAt > known.checkedAt)
  ) {
    return { result: fresh, since: fresh.checkedAt };
  }
  const baseline = latest ?? prior;
  return {
    result: null,
    since: baseline === null ? null : (baseline.reachability?.checkedAt ?? ""),
  };
}

export function environmentDiscoveryActivity(input: {
  readonly onboarding: boolean;
  readonly refreshWhileEmpty: boolean;
  readonly offline: boolean;
  readonly visible: boolean;
  readonly firstListComplete: boolean;
}) {
  const emptyAndOnline = !input.visible && !input.offline;
  return {
    poll: emptyAndOnline && (input.onboarding || input.refreshWhileEmpty),
    waiting: emptyAndOnline && input.onboarding && !input.firstListComplete,
  };
}
