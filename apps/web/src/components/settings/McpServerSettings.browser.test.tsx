import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type McpServerSettingsResult,
  type ServerSettings,
} from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { McpServerSettings } from "./McpServerSettings";

vi.mock(import("../../state/server"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const actual = await original();
  const allowed = Atom.make(true);
  const statuses = Atom.make(
    AsyncResult.success<McpServerSettingsResult>({
      kind: "statuses",
      servers: [
        { server: "tracker", signedIn: true },
        { server: "wiki", signedIn: false },
      ],
    }),
  );
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configureMcpServer: {
        ...actual.serverEnvironment.configureMcpServer,
        permissionAtom: () => allowed,
      },
      mcpServerSignInStatuses: () => statuses,
    },
  };
});

it("groups MCP servers by the selected environment's stored sign-in state", async () => {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpGatewayEnabled: true,
    mcpServers: {
      tracker: {
        enabled: true,
        transport: { type: "http", url: "https://tracker.example/mcp", headers: [] },
      },
      wiki: {
        enabled: true,
        transport: { type: "http", url: "https://wiki.example/mcp", headers: [] },
      },
      command: {
        enabled: true,
        transport: { type: "stdio", command: "fixture", args: [], env: [] },
      },
    },
  };
  await using screen = await render(
    <McpServerSettings
      environmentId={EnvironmentId.make("environment")}
      projectId={undefined}
      settings={settings}
      editingDisabled={false}
    />,
  );
  const table = screen.getByRole("table", { name: "MCP servers" });
  const signedIn = table.getByRole("rowgroup", { name: "Signed in" });
  const signedOut = table.getByRole("rowgroup", { name: "Available for sign-in" });
  const other = table.getByRole("rowgroup", { name: "Other servers" });
  await expect.element(signedIn.getByRole("rowheader", { name: "tracker" })).toBeVisible();
  await expect.element(signedOut.getByRole("rowheader", { name: "wiki" })).toBeVisible();
  await expect.element(other.getByRole("rowheader", { name: "command" })).toBeVisible();
  await expect.element(table.getByRole("button", { name: "Sign out of tracker" })).toBeEnabled();
  await expect.element(table.getByRole("button", { name: "Sign in to wiki" })).toBeEnabled();
});
