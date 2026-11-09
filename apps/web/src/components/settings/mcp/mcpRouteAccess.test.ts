import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  RelayConnectionTarget,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "@cocode/client-runtime/connection";
import { EnvironmentId } from "@cocode/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { mcpRouteAccess, type McpRouteAccess } from "./mcpRouteAccess";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const RELAY_HTTP_BASE_URL = "https://desk.tunnel.example.com/";

function direct(httpBaseUrl: string): ConnectionRoute {
  return {
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Desk",
      connectionId: httpBaseUrl,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: httpBaseUrl,
        environmentId: ENVIRONMENT_ID,
        label: "Desk",
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
      }),
    ),
  };
}

const RELAY: ConnectionRoute = {
  target: new RelayConnectionTarget({ environmentId: ENVIRONMENT_ID, label: "Desk" }),
  profile: Option.none(),
};

const ENTRY: ConnectionCatalogEntry = { ...RELAY, enabled: true };

describe("mcpRouteAccess", () => {
  it.each<{
    readonly name: string;
    readonly route: ConnectionRoute;
    readonly relayHttpBaseUrl?: string;
    readonly access: McpRouteAccess;
  }>([
    {
      name: "plain http on loopback stays usable on this device",
      route: direct("http://localhost:3773/"),
      access: { _tag: "ThisDevice", mcpUrl: "http://localhost:3773/mcp" },
    },
    {
      name: "loopback keeps its own address when the relay address is known",
      route: direct("http://localhost:3773/"),
      relayHttpBaseUrl: RELAY_HTTP_BASE_URL,
      access: { _tag: "ThisDevice", mcpUrl: "http://localhost:3773/mcp" },
    },
    {
      name: "plain http on a LAN address cannot finish an OAuth sign-in",
      route: direct("http://192.168.1.10:3773/"),
      access: { _tag: "Cleartext", mcpUrl: "http://192.168.1.10:3773/mcp" },
    },
    {
      name: "https on a tailnet stays out of reach of hosted agents",
      route: direct("https://desk.tail1234.ts.net/"),
      access: { _tag: "PrivateNetwork", mcpUrl: "https://desk.tail1234.ts.net/mcp" },
    },
    {
      name: "https on a public host reaches hosted agents",
      route: direct("https://desk.example.com/"),
      access: { _tag: "Internet", mcpUrl: "https://desk.example.com/mcp" },
    },
    {
      name: "CoCode Connect reaches hosted agents through the relay address",
      route: RELAY,
      relayHttpBaseUrl: RELAY_HTTP_BASE_URL,
      access: { _tag: "Internet", mcpUrl: "https://desk.tunnel.example.com/mcp" },
    },
    {
      name: "CoCode Connect has no address before discovery finds the relay",
      route: RELAY,
      access: { _tag: "NoAddress" },
    },
  ])("$name", ({ route, relayHttpBaseUrl, access }) => {
    expect(mcpRouteAccess(ENTRY, route, relayHttpBaseUrl)).toEqual(access);
  });
});
