import { describe, expect, it } from "vite-plus/test";

import { COCODE_MCP_TOOL_NAMES, resolveCoCodeMcpToolPresentation } from "./cocodeMcpToolPresentation.ts";

describe("resolveCoCodeMcpToolPresentation", () => {
  it("recognizes every CoCode tool across provider prefixes and completion suffixes", () => {
    for (const tool of COCODE_MCP_TOOL_NAMES) {
      const presentation = resolveCoCodeMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__cocode__",
        "mcp__cocode__",
        "mcp__cocode__",
        "CoCode-code.",
        "cocode/",
        "cocode:",
        "mcp_cocode_",
        "CoCode ",
        "CoCode ",
        "cocode · ",
      ]) {
        expect(resolveCoCodeMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveCoCodeMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveCoCodeMcpToolPresentation("cocode-thread_opencode2-adapter_delegate_task")?.displayName,
    ).toBe("Delegate a child task");
    expect(resolveCoCodeMcpToolPresentation("cocode-thread_opencode2-adapter_not_a_tool")).toBeNull();
  });
});
