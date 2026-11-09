import {
  connectionRouteKind,
  environmentMcpUrl,
  routeEntry,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "@cocode/client-runtime/connection";

export type McpRouteAccess =
  | { readonly _tag: "NoAddress" }
  | { readonly _tag: "ThisDevice"; readonly mcpUrl: string }
  | { readonly _tag: "Cleartext"; readonly mcpUrl: string }
  | { readonly _tag: "PrivateNetwork"; readonly mcpUrl: string }
  | { readonly _tag: "Internet"; readonly mcpUrl: string };

export function mcpRouteAccess(
  entry: ConnectionCatalogEntry,
  route: ConnectionRoute,
  relayHttpBaseUrl: string | undefined,
): McpRouteAccess {
  const kind = connectionRouteKind(route);
  const mcpUrl = environmentMcpUrl({
    entry: routeEntry(entry, route),
    relayHttpBaseUrl: kind === "relay" ? relayHttpBaseUrl : undefined,
  });
  if (mcpUrl === null) return { _tag: "NoAddress" };
  switch (kind) {
    case "ssh":
      return { _tag: "NoAddress" };
    case "relay":
      return { _tag: "Internet", mcpUrl };
    case "loopback":
      return { _tag: "ThisDevice", mcpUrl };
    case "lan":
    case "vpn":
    case "tailnet":
    case "public":
      if (new URL(mcpUrl).protocol !== "https:") return { _tag: "Cleartext", mcpUrl };
      return kind === "public" ? { _tag: "Internet", mcpUrl } : { _tag: "PrivateNetwork", mcpUrl };
    default:
      return kind satisfies never;
  }
}
