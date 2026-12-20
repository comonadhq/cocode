import { describe, expect, it } from "vite-plus/test";

import { MCP_APPS, mcpHandoffAction } from "./mcpApps";

const MCP_URL = "https://desk.example.com/mcp";

describe("MCP_APPS handoff", () => {
  it("[control:int-mcp-handoff-url] builds https connector links for direct-open apps", () => {
    const claude = MCP_APPS.find((app) => app.id === "claude");
    expect(claude).toBeDefined();
    const action = mcpHandoffAction(claude!, MCP_URL);
    expect(action).not.toBeNull();
    const url = new URL(action!.link);
    expect(url.origin).toBe("https://claude.ai");
    expect(url.searchParams.get("connectorName")).toBe("CoCode");
    expect(url.searchParams.get("connectorUrl")).toBe(MCP_URL);
    expect(action!.copy).toBeNull();
  });

  it("[control:int-mcp-handoff-copy] provides copy-url handoff for ChatGPT", () => {
    const chatgpt = MCP_APPS.find((app) => app.id === "chatgpt");
    expect(chatgpt).toBeDefined();
    expect(mcpHandoffAction(chatgpt!, MCP_URL)).toMatchObject({
      link: "https://chatgpt.com/plugins",
      copy: { text: MCP_URL },
    });
  });

  it("[control:int-mcp-handoff-failure] keeps manual steps available alongside copy-message handoffs", () => {
    const muse = MCP_APPS.find((app) => app.id === "muse");
    expect(muse).toBeDefined();
    expect(muse!.steps.length).toBeGreaterThan(0);
    expect(mcpHandoffAction(muse!, MCP_URL)).toMatchObject({
      link: "https://muse.ai",
      copy: { text: `Create a custom connector for the MCP server ${MCP_URL}.` },
    });
  });
});
