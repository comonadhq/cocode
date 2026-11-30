import { describe, expect, it } from "vite-plus/test";

import { MCP_CLIENT_GUIDES, mcpClientHandoff } from "./mcpClientGuides";

const MCP_URL = "https://prod-a1.cocoderelay.com/mcp?x=1&y=two words";

describe("MCP client guide handoffs", () => {
  it("fill in CoCode and the encoded URL for Poke and Claude", () => {
    const opened = (id: string) => {
      const guide = MCP_CLIENT_GUIDES.find((candidate) => candidate.id === id)!;
      return new URL(mcpClientHandoff(guide, MCP_URL)!.url);
    };
    const poke = opened("poke");
    expect(poke.searchParams.get("name")).toBe("CoCode");
    expect(poke.searchParams.get("url")).toBe(MCP_URL);
    const claude = opened("claude");
    expect(claude.searchParams.get("connectorName")).toBe("CoCode");
    expect(claude.searchParams.get("connectorUrl")).toBe(MCP_URL);
  });

  // The desktop app opens only https links and the app launch links it lists.
  it.each(MCP_CLIENT_GUIDES.map((guide) => [guide.name, guide] as const))(
    "%s opens only https or allowed app launch links",
    (_, guide) => {
      const action = mcpClientHandoff(guide, MCP_URL);
      for (const url of [action?.url, guide.docsUrl].filter((value) => value != null)) {
        expect(new URL(url).protocol).toBe("https:");
      }
      const appUrl = action?.appUrl == null ? null : new URL(action.appUrl);
      expect(appUrl?.protocol ?? null).toBe(guide.id === "grok-bot" ? "grokbot:" : null);
      if (appUrl) expect(appUrl.searchParams.get("text")).toBe(action?.copy?.text);
    },
  );
});
