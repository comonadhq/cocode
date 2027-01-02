import type { V2AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@cocode/provider-core/server/runtimeInstructions";

import {
  COCODE_BROWSER_TOOL_INSTRUCTIONS,
  COCODE_DEVICE_TOOL_INSTRUCTIONS,
  cocodeCodeOrchestrationSections,
} from "@cocode/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface CoCodeToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
  /** Its brief comes with its messages, so it gets none of the general sections. */
  readonly captain?: boolean;
}

const normalizeAvailability = (
  availability: boolean | CoCodeToolAvailability,
): CoCodeToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (tools: CoCodeToolAvailability): string =>
  [
    tools.browser ? COCODE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? COCODE_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

export interface CodexRuntimeInfo {
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | CoCodeToolAvailability = true,
): Record<string, V2AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const captain = availability.captain === true;
  const tools = captain ? "" : toolInstructions(availability);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      (captain
        ? []
        : cocodeCodeOrchestrationSections(availability.nativeSubagents, {
            themeRouting: true,
            widgetRouting: availability.homeWidgets === true,
          })
      ).map((section, index) => [
        `cocode_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    cocode_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({
        harness: "Codex",
        ...runtime,
        pullRequestLinking: !captain,
      }),
    },
    ...(tools ? { cocode_tools: { kind: "application", value: tools } } : {}),
  };
}
