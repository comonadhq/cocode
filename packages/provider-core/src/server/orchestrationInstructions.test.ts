import { assert, describe, it } from "@effect/vitest";

import {
  COCODE_BROWSER_TOOL_INSTRUCTIONS,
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

  it.each([
    ["device", "## CoCode devices"],
    ["browser", "## CoCode browser"],
  ])("reach OpenCode and Cursor only when the session holds %s access", (tool, heading) => {
    const prompt = (input: {
      readonly granted: boolean;
      readonly orchestrationDelivered: boolean;
      readonly delivered: boolean;
    }) =>
      cocodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasCoCodeMcp: true,
        hasDeviceTools: tool === "device" && input.granted,
        hasBrowserTools: tool === "browser" && input.granted,
        orchestrationDelivered: input.orchestrationDelivered,
        deviceInstructionsDelivered: tool === "device" && input.delivered,
        browserInstructionsDelivered: tool === "browser" && input.delivered,
      });
    const block =
      tool === "device" ? COCODE_DEVICE_TOOL_INSTRUCTIONS : COCODE_BROWSER_TOOL_INSTRUCTIONS.trim();
    assert.include(
      cocodeOrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
      block,
    );
    assert.notInclude(cocodeOrchestrationSystemPrompt(true, false, false), heading);
    assert.isUndefined(cocodeOrchestrationSystemPrompt(false, true, true));

    assert.include(
      prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
      block,
    );
    assert.notInclude(
      prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
      heading,
    );

    const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
    assert.include(late, block);
    assert.notInclude(late, COCODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(
      prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
      "Check the login screen.",
    );
  });

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      cocodeOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasCoCodeMcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        hasBrowserTools: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), COCODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("[control:sync-fix-31540] changes ACP guidance with browser and device access", () => {
    const state = {
      interactionMode: "default",
      hasCoCodeMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = cocodeAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = cocodeAcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## CoCode browser"), hasBrowserTools);
      assert.equal(
        cocodeAcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        cocodeAcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## CoCode browser",
      );
    }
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
