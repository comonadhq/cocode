import {
  ProviderDriverKind,
  suggestMcpServerName,
  type AgentMcpServer,
  type McpGatewayServer,
  type McpServerConfig,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  gatewayOffImpact,
  groupMcpServers,
  isAgentMcpServerInCoCode,
  mcpServerNote,
  sortAgentMcpServers,
} from "./toolsSettings.logic";

describe("toolsSettings.logic", () => {
  it("[control:sync-fix-52128] recognizes numbered imports after truncation and reserved names only at the same address", () => {
    const transport = {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [],
    } satisfies McpServerConfig["transport"];
    const saved = { enabled: true, transport };
    const server = (name: string): AgentMcpServer => ({
      name,
      transport,
      valuesToEnter: [],
      dropped: [],
      sources: [],
    });
    for (const name of ["a".repeat(60), "cocode", "cocode-direct"]) {
      const first = suggestMcpServerName(name, new Set());
      const imported = suggestMcpServerName(name, new Set([first]));
      expect(isAgentMcpServerInCoCode(server(name), { [imported]: saved }), name).toBe(true);
      expect(
        isAgentMcpServerInCoCode(server(name), {
          [imported]: { ...saved, transport: { ...transport, url: "https://other.example/mcp" } },
        }),
      ).toBe(false);
    }
    expect(isAgentMcpServerInCoCode(server("docs"), { "docs-01": saved, "docs-1": saved })).toBe(
      false,
    );
  });

  it("groups and orders gateway servers by sign-in state and availability", () => {
    const servers: ReadonlyArray<McpGatewayServer> = [
      {
        name: "turned-off",
        summary: "https://off.example/mcp",
        unavailable: "turned-off",
        signIn: "signed-out",
      },
      { name: "zeta", summary: "https://zeta.example/mcp", signIn: "signed-out" },
      { name: "alpha", summary: "https://alpha.example/mcp", signIn: "signed-in" },
      { name: "local-cmd", summary: "npx mcp", unavailable: "runs-locally", signIn: "no-sign-in" },
      {
        name: "signed-off-but-held",
        summary: "https://held.example/mcp",
        unavailable: "turned-off",
        signIn: "signed-in",
      },
      { name: "down", summary: "https://down.example/mcp", signIn: "unreachable" },
    ];
    const grouped = groupMcpServers(servers);
    expect(grouped.showGroupHeaders).toBe(true);
    expect(grouped.groups.map((group) => [group.group, group.servers.map((s) => s.name)])).toEqual([
      ["signed-in", ["alpha", "signed-off-but-held"]],
      ["needs-sign-in", ["zeta"]],
      ["other", ["down", "local-cmd", "turned-off"]],
    ]);
  });

  it("reports Labs-off impact accurately for OAuth servers", () => {
    const signedIn: McpGatewayServer = {
      name: "linear",
      summary: "https://mcp.linear.app/mcp",
      unavailable: "labs-off",
      signIn: "signed-in",
    };
    const signedOut: McpGatewayServer = {
      name: "github",
      summary: "https://api.githubcopilot.com/mcp/",
      unavailable: "labs-off",
      signIn: "signed-out",
    };
    expect(gatewayOffImpact(true, [signedIn, signedOut])).toBeNull();
    expect(gatewayOffImpact(false, [signedIn])).toBe("use");
    expect(gatewayOffImpact(false, [signedOut])).toBe("sign-in");
    expect(gatewayOffImpact(false, [signedIn, signedOut])).toBe("sign-in-and-use");
  });

  it("distinguishes headers, no-sign-in, local, and signed-in notes", () => {
    const headerConfig: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://api.example/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
      },
    };
    expect(
      mcpServerNote(
        { name: "api", summary: "https://api.example/mcp", signIn: "no-sign-in" },
        headerConfig,
      ),
    ).toEqual({ kind: "headers", tone: "ready" });
    expect(
      mcpServerNote(
        { name: "open", summary: "https://open.example/mcp", signIn: "no-sign-in" },
        {
          enabled: true,
          transport: { type: "http", url: "https://open.example/mcp", headers: [] },
        },
      ),
    ).toEqual({ kind: "no-sign-in", tone: "ready" });
    expect(
      mcpServerNote(
        {
          name: "held",
          summary: "https://held.example/mcp",
          unavailable: "turned-off",
          signIn: "signed-in",
        },
        undefined,
      ),
    ).toEqual({ kind: "signed-in-turned-off", tone: "warning" });
  });

  it("keeps other project variants importable while marking exact matches as added", () => {
    const configs: Record<string, McpServerConfig> = {
      docs: {
        enabled: true,
        transport: { type: "stdio", command: "npx", args: ["docs-mcp", "--repo", "a"], env: [] },
      },
      "docs-2": {
        enabled: true,
        transport: {
          type: "http",
          url: "https://docs.example/mcp",
          headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        },
      },
    };
    const sameStdio: AgentMcpServer = {
      name: "docs",
      transport: { type: "stdio", command: "npx", args: ["docs-mcp", "--repo", "a"], env: [] },
      valuesToEnter: [],
      dropped: [],
      sources: [
        { agent: "Claude", driver: ProviderDriverKind.make("claudeAgent"), file: "~/.claude.json" },
      ],
    };
    const differentArgs: AgentMcpServer = {
      ...sameStdio,
      transport: { type: "stdio", command: "npx", args: ["docs-mcp", "--repo", "b"], env: [] },
    };
    const suffixedHttp: AgentMcpServer = {
      name: "docs",
      transport: {
        type: "http",
        url: "https://docs.example/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true }],
      },
      valuesToEnter: ["Authorization header"],
      dropped: [],
      sources: [
        { agent: "Cursor", driver: ProviderDriverKind.make("cursor"), file: "~/.cursor/mcp.json" },
      ],
    };
    const unsupportedSse: AgentMcpServer = {
      name: "legacy",
      unsupported: "sse",
      valuesToEnter: [],
      dropped: [],
      sources: [
        { agent: "Codex", driver: ProviderDriverKind.make("codex"), file: "~/.codex/config.toml" },
      ],
    };

    expect(isAgentMcpServerInCoCode(sameStdio, configs)).toBe(true);
    expect(isAgentMcpServerInCoCode(differentArgs, configs)).toBe(false);
    expect(isAgentMcpServerInCoCode(suffixedHttp, configs)).toBe(true);
    expect(isAgentMcpServerInCoCode(unsupportedSse, configs)).toBe(false);

    expect(
      sortAgentMcpServers([unsupportedSse, sameStdio, differentArgs], configs).map((s) =>
        s.transport?.type === "stdio" ? s.transport.args.at(-1) : s.name,
      ),
    ).toEqual(["b", "a", "legacy"]);
  });

  it("formats compact and detailed agent sources", () => {
    const sources = [
      {
        agent: "Claude",
        driver: ProviderDriverKind.make("claudeAgent"),
        file: "~/.claude.json",
        project: "~/work/cocode",
      },
      {
        agent: "Cursor",
        driver: ProviderDriverKind.make("cursor"),
        file: "~/.cursor/mcp.json",
      },
    ];
    expect(formatAgentSourcesCompact(sources)).toBe("Claude · cocode, Cursor");
    expect(formatAgentSourcesDetail(sources)).toBe(
      "Claude · ~/work/cocode (~/.claude.json)\nCursor (~/.cursor/mcp.json)",
    );
  });
});
