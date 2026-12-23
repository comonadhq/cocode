import { assert, it } from "@effect/vitest";
import { McpServerName } from "@cocode/contracts/agentTools";
import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts/settings";

import { gatewayStillAllows } from "./mcpGatewayPolicy.ts";

const settingsWith = (url: string, authorization: string) => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    [McpServerName.make("notes")]: {
      enabled: true,
      transport: {
        type: "http" as const,
        url,
        headers: [{ name: "Authorization", value: authorization, sensitive: true }],
      },
    },
  },
});

const routed = {
  name: McpServerName.make("notes"),
  transport: {
    type: "http" as const,
    url: "https://notes.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer abc123", sensitive: true }],
  },
};

it("allows a route whose config is the configured one with its references expanded", () => {
  const thread = { projectId: null };
  // Sessions route the expanded config; settings keep the references.
  assert.isTrue(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Bearer ${TOKEN}"), thread, routed),
  );
  assert.isTrue(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer abc123"), thread, routed),
  );
  // A changed literal ends the route, as before.
  assert.isFalse(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer other"), thread, routed),
  );
  assert.isFalse(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Token ${TOKEN}"), thread, routed),
  );
  // Repeated references with different defaults can expand to each occurrence's fallback when unset.
  const multiDefault = "https://notes.example/${PATH_SUFFIX:-mcp}?resource=${PATH_SUFFIX:-default}";
  const routedWithDefaults = {
    ...routed,
    transport: { ...routed.transport, url: "https://notes.example/mcp?resource=default" },
  };
  assert.isTrue(
    gatewayStillAllows(settingsWith(multiDefault, "Bearer ${TOKEN}"), thread, routedWithDefaults),
  );
  // When set to a non-empty value, every occurrence expands to that same value.
  const routedWithValue = {
    ...routed,
    transport: { ...routed.transport, url: "https://notes.example/custom?resource=custom" },
  };
  assert.isTrue(
    gatewayStillAllows(settingsWith(multiDefault, "Bearer ${TOKEN}"), thread, routedWithValue),
  );
  // Mismatched non-default values are still rejected.
  const routedMismatched = {
    ...routed,
    transport: { ...routed.transport, url: "https://notes.example/mcp?resource=other" },
  };
  assert.isFalse(
    gatewayStillAllows(settingsWith(multiDefault, "Bearer ${TOKEN}"), thread, routedMismatched),
  );
  // Changing a fallback template invalidates a routed server whose configured template was recorded.
  const routedFromTemplate = {
    ...routed,
    transport: {
      ...routed.transport,
      headers: [{ name: "Authorization", value: "Bearer old-secret", sensitive: true }],
    },
    configuredTransport: {
      type: "http" as const,
      url: "https://notes.example/mcp",
      headers: [{ name: "Authorization", value: "Bearer ${TOKEN:-old-secret}", sensitive: true }],
    },
  };
  assert.isTrue(
    gatewayStillAllows(
      settingsWith("https://notes.example/mcp", "Bearer ${TOKEN:-old-secret}"),
      thread,
      routedFromTemplate,
    ),
  );
  assert.isFalse(
    gatewayStillAllows(
      settingsWith("https://notes.example/mcp", "Bearer ${TOKEN:-new-secret}"),
      thread,
      routedFromTemplate,
    ),
  );
});
