import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionRoute,
} from "@cocode/client-runtime/connection";
import { Discovery } from "@cocode/client-runtime/relay";
import { EnvironmentId } from "@cocode/contracts";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

vi.mock("../../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/environments")>()),
  useEnvironments: () => ({ isReady: true, environments: ENVIRONMENTS }),
  usePrimaryEnvironmentId: () => null,
  useRelayEnvironmentDiscovery: () => Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
}));
vi.mock("../../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/session")>()),
  usePreparedConnection: () => Option.none(),
}));
vi.mock("../useSettingsProjectGroups", () => ({ useSettingsProjectGroups: () => [] }));

import { render } from "../../../../test/render";
import { SettingsScopeProvider } from "../SettingsScopeContext";
import { OutsideAgentsSettings } from "./OutsideAgentsSettings";

function direct(environmentId: string, label: string, httpBaseUrl: string): ConnectionRoute {
  const id = EnvironmentId.make(environmentId);
  return {
    target: new BearerConnectionTarget({ environmentId: id, label, connectionId: httpBaseUrl }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: httpBaseUrl,
        environmentId: id,
        label,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
      }),
    ),
  };
}

const LAPTOP = direct("laptop", "Laptop", "https://laptop.example.com/");
const DESK_PUBLIC = direct("desk", "Desk", "https://desk.example.com/");
const DESK_LAN = direct("desk", "Desk", "http://192.168.1.10:3773/");

const ENVIRONMENTS = [
  {
    environmentId: EnvironmentId.make("laptop"),
    label: "Laptop",
    displayUrl: "https://laptop.example.com/",
    relayManaged: false,
    entry: { ...LAPTOP, enabled: true },
    connection: { phase: "available", error: null, traceId: null },
    serverConfig: null,
  },
  {
    environmentId: EnvironmentId.make("desk"),
    label: "Desk",
    displayUrl: "https://desk.example.com/",
    relayManaged: false,
    entry: { ...DESK_PUBLIC, alternateRoutes: [DESK_LAN], enabled: true },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: { environment: { platform: { os: "linux" } }, settings: {} },
  },
];

it("guides agents to the first connected environment and warns about its http route", async () => {
  await using screen = await render(
    <SettingsScopeProvider search={{}} singleEnvironment onChange={() => undefined}>
      <OutsideAgentsSettings />
    </SettingsScopeProvider>,
  );

  const mcpUrl = screen.getByRole("group", { name: "MCP URL" });
  await expect.element(mcpUrl).toBeVisible();
  expect(mcpUrl.element().textContent).toBe("https://desk.example.com/mcp");
  const routes = screen.getByRole("list", { name: "Routes" }).getByRole("listitem");
  await expect
    .element(routes.filter({ hasText: "http://192.168.1.10:3773/mcp" }).getByRole("alert"))
    .toHaveTextContent(
      "Plain http. Agents find the server here but cannot finish signing in. Use an https route or CoCode Connect.",
    );
  expect(
    routes.filter({ hasText: "https://desk.example.com/mcp" }).getByRole("alert").elements(),
  ).toHaveLength(0);
});
