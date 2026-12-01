import { describe, expect, it } from "vite-plus/test";

import {
  COCODE_MCP_TOOL_NAMES,
  resolveCoCodeMcpSummaryAction,
  resolveCoCodeMcpToolDefinition,
  resolveCoCodeMcpToolPresentation,
} from "./cocodeMcpToolPresentation.ts";
import { LEGACY_MCP_SERVER_NAMES } from "./legacyNames.ts";

describe("resolveCoCodeMcpToolPresentation", () => {
  it("recognizes every CoCode tool across provider prefixes and completion suffixes", () => {
    for (const tool of COCODE_MCP_TOOL_NAMES) {
      const presentation = resolveCoCodeMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__cocode__",
        "mcp__cocode__",
        "mcp__cocode__",
        "CoCode-code.",
        "cocode.",
        "cocode-direct.",
        "mcp__cocode_direct__",
        "cocode/",
        "cocode:",
        "mcp_cocode_",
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

  it("still recognizes tools addressed with the previous server names", () => {
    const tool = "delegate_task";
    const presentation = resolveCoCodeMcpToolPresentation(tool);
    for (const server of LEGACY_MCP_SERVER_NAMES) {
      expect(resolveCoCodeMcpToolPresentation(`mcp__${server}__${tool}`), server).toEqual(
        presentation,
      );
      expect(resolveCoCodeMcpToolPresentation(`${server}:${tool}`), server).toEqual(presentation);
    }
    const legacyThread = `${LEGACY_MCP_SERVER_NAMES[0]}-thread_opencode2-adapter_delegate_task`;
    expect(resolveCoCodeMcpToolPresentation(legacyThread)?.displayName).toBe(
      "Delegate a child task",
    );
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveCoCodeMcpToolPresentation("cocode-thread_opencode2-adapter_delegate_task")
        ?.displayName,
    ).toBe("Delegate a child task");
    expect(
      resolveCoCodeMcpToolPresentation("cocode-thread_opencode2-adapter_not_a_tool"),
    ).toBeNull();
  });
});

describe("resolveCoCodeMcpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveCoCodeMcpToolDefinition("mcp__cocode__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveCoCodeMcpToolDefinition("preview_type")?.labels);
    expect(
      resolveCoCodeMcpToolDefinition("cocode_thread_transfer", { action: "fork" })?.displayName,
    ).toBe(resolveCoCodeMcpToolDefinition("cocode_thread_fork")?.displayName);
    expect(resolveCoCodeMcpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveCoCodeMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveCoCodeMcpSummaryAction("mcp__cocode__cocode_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveCoCodeMcpSummaryAction("cocode_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveCoCodeMcpSummaryAction("cocode_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveCoCodeMcpSummaryAction("cocode_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveCoCodeMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveCoCodeMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
    expect(resolveCoCodeMcpSummaryAction("cocode_shared_context_retrieve", {})).toBe(
      "shared-context-retrieve",
    );
    expect(resolveCoCodeMcpSummaryAction("cocode_shared_context_propose", {})).toBe(
      "shared-context-propose",
    );
  });
});
