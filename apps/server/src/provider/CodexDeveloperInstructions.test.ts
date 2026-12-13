import * as NodeAssert from "node:assert/strict";
import { COCODE_ORCHESTRATION_INSTRUCTIONS } from "@cocode/provider-core/server/orchestrationInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  it("[control:sync-fix-53642] sends app theme routing only to Codex and keeps source edits distinct", () => {
    const context = buildCodexAdditionalContext(
      { model: "custom-model" },
      { browser: false, device: false, nativeSubagents: false },
    );
    const sections = Object.values(context).map((entry) => entry.value);
    const routing = sections.filter((text) => text.includes("cocode_theme_read"));
    NodeAssert.equal(routing.length, 1);
    NodeAssert.match(routing.join(""), /cocode_theme_read.*cocode_theme_set.*source.*project/);
    NodeAssert.doesNotMatch(COCODE_ORCHESTRATION_INSTRUCTIONS, /cocode_theme_(read|set)/);
  });
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
