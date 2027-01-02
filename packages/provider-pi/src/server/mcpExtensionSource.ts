// oxlint-disable-next-line effecttsgo/node-builtin-import -- Unbundled Node loads the extension as text in dev and tests.
import * as NodeFS from "node:fs";
import {
  COCODE_BROWSER_TOOL_INSTRUCTIONS,
  COCODE_ORCHESTRATION_INSTRUCTIONS,
  cocodeCodeOrchestrationSections,
} from "@cocode/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@cocode/provider-core/server/runtimeInstructions";
import { SKILL_TRAILING_PUNCTUATION } from "@cocode/shared/composerInlineTokens";
import { LEGACY_PI_MCP_HIDDEN_PREFIX } from "@cocode/shared/legacyNames";
import { SCRIPT_PUNCTUATION } from "@cocode/shared/markdownLinks";

export const PI_MCP_PUBLIC_PREFIX = "mcp__cocode__";
export const PI_MCP_HIDDEN_PREFIX = LEGACY_PI_MCP_HIDDEN_PREFIX;

export const PI_COCODE_MCP_EXTENSION_FILENAME = "pi-cocode-mcp-extension.ts";

export const COCODE_MCP_BROWSER_TOOLS_ENV = "COCODE_MCP_BROWSER_TOOLS";
export const COCODE_CAPTAIN_ENV = "COCODE_CAPTAIN";

export const COCODE_MCP_URL_ENV = "COCODE_MCP_URL";
export const COCODE_MCP_BEARER_ENV = "COCODE_MCP_BEARER_TOKEN";
export const COCODE_PI_RUNTIME_MODE_ENV = "COCODE_PI_RUNTIME_MODE";
export const COCODE_PI_MCP_EXTENSION_PATH_ENV = "COCODE_PI_MCP_EXTENSION_PATH";
export const PI_COCODE_SERVICE_TIER_COMMAND = "cocode-service-tier";
// Tells the extension how much of the next prompt is handed-off history: "<history length> <prompt length>".
export const PI_COCODE_INLINE_CONTEXT_COMMAND = "cocode-inline-context";
export const PI_COCODE_PREPARED_COMPACTION_COMMAND = "cocode-prepared-compaction";
// Pi reports no compaction settings over RPC, so the extension reports its model's compaction
// point as this status whenever a turn starts or the model changes.
export const PI_COCODE_COMPACTION_POINT_STATUS = "cocode-compaction-point";
// Turns that status on; CoCode sends it before each turn while background compaction is on.
export const PI_COCODE_COMPACTION_POINT_COMMAND = "cocode-compaction-point";
// Pi's built-in compaction.reserveTokens.
const PI_DEFAULT_COMPACTION_RESERVE_TOKENS = 16_384;
// Anthropic models with fast mode (the \`speed\` field, no beta header); Pi's catalog lists no tiers for them.
export const PI_ANTHROPIC_FAST_MODE_MODELS = [
  "claude-fable-5-2",
  "claude-mythos-5-2",
  "claude-opus-5-5",
] as const;

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

// Pi serializes the first 2,000 characters of a tool result. Keep that prefix intact
// and show a bounded continuation only to the summarizer on the copy.
export const COCODE_PI_CACHE_SESSION_ID_ENV = "COCODE_PI_CACHE_SESSION_ID";

/**
 * Loaded into a prompt-suggestion copy of a session: nothing the prediction asks for may run,
 * and requests carry the live session's id, which providers like OpenAI key their cache on.
 */
export const PI_COCODE_SUGGESTION_GUARD_EXTENSION_SOURCE = `\
const LIVE_SESSION_ID = process.env[${JSON.stringify("COCODE_PI_CACHE_SESSION_ID")}];

export default function cocodeSuggestionGuard(pi) {
  pi.on("tool_call", () => ({
    block: true,
    reason: "Tools are unavailable while predicting the next prompt.",
  }));
  if (!LIVE_SESSION_ID) return;
  const own = (ctx) => ctx.sessionManager.getSessionId();
  pi.on("before_provider_request", (event, ctx) =>
    event.payload?.prompt_cache_key === own(ctx)
      ? { ...event.payload, prompt_cache_key: LIVE_SESSION_ID }
      : undefined,
  );
  pi.on("before_provider_headers", (event, ctx) => {
    for (const [name, value] of Object.entries(event.headers)) {
      if (value === own(ctx)) event.headers[name] = LIVE_SESSION_ID;
    }
  });
}
`;

export const PI_COCODE_COMPACTION_EXTENSION_SOURCE = `\
import * as Pi from "@earendil-works/pi-coding-agent";

function preserveToolOutput(preparation) {
  const withTail = (message) => {
    if (message.role !== "toolResult" || !Array.isArray(message.content) ||
        !message.content.every((part) => part?.type === "text" && typeof part.text === "string")) return [message];
    const output = message.content.map((part) => part.text).join("");
    if (output.length <= 2000 || Pi.serializeConversation?.([message])?.includes(output)) return [message];
    const tail = output.slice(Math.max(2000, output.length - 750)).toWellFormed();
    const text = "[end of preceding tool result]\\n" + tail;
    return [message, { ...message, content: [{ type: "text", text }] }];
  };
  preparation.messagesToSummarize = preparation.messagesToSummarize.flatMap(withTail);
  preparation.turnPrefixMessages = preparation.turnPrefixMessages.flatMap(withTail);
}

export default function cocodeCompaction(pi: Pi.ExtensionAPI) {
  pi.on("session_before_compact", ({ preparation }) => {
    const { messagesToSummarize, turnPrefixMessages, settings, tokensBefore } = preparation;
    const messages = [...messagesToSummarize, ...turnPrefixMessages];
    // With a large new prompt Pi may only be summarizing a tiny preceding turn.
    // Wait until the cut advances past enough history to leave space for another step.
    const minimum = Math.min(settings?.keepRecentTokens ?? 0, tokensBefore / 10);
    if (Pi.estimateTokens && messages.reduce((sum, message) => sum + Pi.estimateTokens(message), 0) < minimum) {
      return { cancel: true };
    }
    preserveToolOutput(preparation);
  });
}
`;

export const piMcpConfig = {
  URL_ENV: COCODE_MCP_URL_ENV,
  TOKEN_ENV: COCODE_MCP_BEARER_ENV,
  RUNTIME_MODE_ENV: COCODE_PI_RUNTIME_MODE_ENV,
  EXTENSION_PATH_ENV: COCODE_PI_MCP_EXTENSION_PATH_ENV,
  BROWSER_TOOLS_ENV: COCODE_MCP_BROWSER_TOOLS_ENV,
  CAPTAIN_ENV: COCODE_CAPTAIN_ENV,
  BROWSER_INSTRUCTIONS: COCODE_BROWSER_TOOL_INSTRUCTIONS.trim(),
  ORCHESTRATION_INSTRUCTIONS: COCODE_ORCHESTRATION_INSTRUCTIONS.trim(),
  DELEGATE_ONLY_INSTRUCTIONS: cocodeCodeOrchestrationSections(false).join("\n\n"),
  PULL_REQUEST_LINKING_INSTRUCTIONS,
  SERVICE_TIER_COMMAND: PI_COCODE_SERVICE_TIER_COMMAND,
  INLINE_CONTEXT_COMMAND: PI_COCODE_INLINE_CONTEXT_COMMAND,
  PREPARED_COMPACTION_COMMAND: PI_COCODE_PREPARED_COMPACTION_COMMAND,
  COMPACTION_POINT_STATUS: PI_COCODE_COMPACTION_POINT_STATUS,
  COMPACTION_POINT_COMMAND: PI_COCODE_COMPACTION_POINT_COMMAND,
  DEFAULT_COMPACTION_RESERVE_TOKENS: PI_DEFAULT_COMPACTION_RESERVE_TOKENS,
  ANTHROPIC_FAST_MODE_MODELS: PI_ANTHROPIC_FAST_MODE_MODELS,
  SKILL_MENTION_PATTERN: String.raw`(?<=(?:^|\s|${SCRIPT_PUNCTUATION.source})[*~]*)\p{Sc}((?:(?!${SCRIPT_PUNCTUATION.source})\S)+)`,
  SKILL_TRAILING_PUNCTUATION: [...SKILL_TRAILING_PUNCTUATION],
  FILE_CHANGE_TOOLS: PI_FILE_CHANGE_TOOLS,
  PUBLIC_PREFIX: PI_MCP_PUBLIC_PREFIX,
  ALIAS_PREFIX: PI_MCP_HIDDEN_PREFIX,
};

declare const __COCODE_PI_MCP_EXTENSION__: string;

const extension =
  typeof __COCODE_PI_MCP_EXTENSION__ === "string"
    ? __COCODE_PI_MCP_EXTENSION__
    : NodeFS.readFileSync(new URL("./mcpExtension.ts", import.meta.url), "utf8");

// Pi loads this file from its cache and resolves its own dependencies.
export const PI_COCODE_MCP_EXTENSION_SOURCE = extension.replace(
  'import { piMcpConfig } from "./mcpExtensionSource.ts";',
  () => `const piMcpConfig = ${JSON.stringify(piMcpConfig)};`,
);
