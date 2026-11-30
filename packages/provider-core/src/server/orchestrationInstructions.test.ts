import { assert, describe, it } from "@effect/vitest";

import {
  COCODE_DEVICE_TOOL_INSTRUCTIONS,
  COCODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  COCODE_ORCHESTRATION_INSTRUCTIONS,
  cocodeAcpPromptWithInstructions,
  cocodeOrchestrationPrompt,
  cocodeOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("CoCode device instructions", () => {
  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of ["`device_list`", "`device_open`", "`agent-device`", "ssh", "`hostId`"]) {
      assert.include(COCODE_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    assert.notInclude(COCODE_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__cocode__device_list,mcp__cocode__device_open,mcp__cocode__device_screenshot,mcp__cocode__device_close`.";
    assert.include(COCODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      COCODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      COCODE_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      COCODE_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("keep the failure rule from taking over or closing a session another thread holds", () => {
    // agent-device's DEVICE_IN_USE advice is to rerun with the owner's --session or close it first.
    assert.include(
      COCODE_DEVICE_TOOL_INSTRUCTIONS,
      "follow its advice once, but never reuse or close another session unless the user explicitly asked; if it still fails,",
    );
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(cocodeOrchestrationSystemPrompt(true, true), COCODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(cocodeOrchestrationSystemPrompt(true, false), "## CoCode devices");
    assert.isUndefined(cocodeOrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      cocodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasCoCodeMcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), COCODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## CoCode devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      cocodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasCoCodeMcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), COCODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), COCODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      cocodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasCoCodeMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), COCODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasCoCodeMcp: true,
      hasDeviceTools: false,
    } as const;
    const withDevices = cocodeAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, COCODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      cocodeAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      cocodeAcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## CoCode devices",
    );
    const withProxy = cocodeAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(cocodeAcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});
