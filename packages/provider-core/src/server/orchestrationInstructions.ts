// oxlint-disable-next-line effecttsgo/node-builtin-import -- prompts are wrapped synchronously; Crypto.digest is effectful.
import * as NodeCrypto from "node:crypto";
import type { ProviderInteractionMode } from "@cocode/contracts/providerPolicy";
import type { McpToolExposureMode } from "./mcpSession.ts";

// In the evals only an OpenAI model (GPT-6 Luna) edited files when asked to restyle CoCode, so
// only Codex carries this line.
const THEME_ROUTING = `- A user who asks by name to restyle CoCode itself means the app they run: \`cocode_theme_read\`, then \`cocode_theme_set\`. One who says they are working on CoCode's source, or on a project's own styles, wants a file edit.
`;

// Without it Haiku wrote WidgetKit code into an empty project. Only servers with the
// `home_widgets` feature flag serve `cocode_widget_set`, so only they carry it.
const WIDGET_ROUTING = `- A widget for the user's own phone Home Screen: \`cocode_widget_set\`, never widget code. Code only for a widget their project's app ships.
`;

export interface CoCodeOrchestrationOptions {
  readonly themeRouting?: boolean;
  readonly widgetRouting?: boolean;
}

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const cocodeCodeOrchestrationSections = (
  nativeSubagents = true,
  { themeRouting = false, widgetRouting = false }: CoCodeOrchestrationOptions = {},
): ReadonlyArray<string> => [
  `## CoCode orchestration

Ordinary coding tasks need no CoCode tools. Asked about the running CoCode app: CoCode tools first (\`cocode_environment_read\`), then files/web.

- ${
    nativeSubagents
      ? `Subagents: your native tool for a child on your provider, a model it offers, no extra settings (Claude \`Agent\`, \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider's model (native types too), user-asked settings, children past native slots, a worktree (\`isolation:"worktree"\`), or if named. Claude, for a background agent or if you have other work meanwhile: \`delegate_task\`, never \`Agent\`. Send async \`delegate_task\`s before \`Agent\`s.`
      : `Use \`delegate_task\` for subagents, including when the child uses your provider and model. Set \`isolation:"worktree"\` for a separate checkout.`
  } Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked or fall back to native tools, Workflow or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Reviews and re-checks: a new \`delegate_task\` by default, with original brief, prior findings and objections.
- To keep working with a reviewer: \`cocode_thread_send\` to the delegate's thread even after it ends. Native: the provider's follow-up tool.
- Give reviewers in separate worktrees a reachable commit or patch. Remote review of unpushed work: paste the complete local \`git diff --binary\` against their base, plus new files and uncommitted edits.
- Fix small findings yourself. Asked for fewer or no delegates: \`task_cancel\` the extras, no replacements.
- Follow a running delegate's \`next\`. Don't poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). Stop a delegate you no longer need with \`task_cancel\`, never \`cocode_thread_interrupt\` on a \`childThreadId\`.
- Subagent or child: no subagents unless your task says to.`,
  `- \`cocode_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for one. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\` (without it: project root). Base: as asked; dependent or unpublished work: its local branch; else the default branch as \`remote/branch\` with \`startFromOrigin:true\`, or the local one with no remote. No setup in its prompt.
- "Create a new worktree and do X there" moves this thread: \`cocode_worktree_handoff\`, not \`git worktree add\` (only if already in one or for an extra checkout).
- Given a thread id, \`cocode_thread_read\` it before you answer about it. To look back past a compaction, \`cocode_thread_read\` this thread (id: \`cocode_thread_list\`), never a transcript file, even if the summary names it. To settle a thread, this one too: \`cocode_thread_organize\`.
- Another machine: \`cocode_environment_links\` lists linked ones. Pass its \`environmentId\` and that machine's \`threadId\` to CoCode tools. Continuing this thread there: \`cocode_thread_handoff\`, not a delegate.
- Unlinked ("delegate this to my vps"): \`cocode_environment_link\` with a \`hint\` from the user's words, never a pairing code in chat.
- Link threads with \`[title](link)\` for bare URIs. Copy formatted links verbatim.
- A login, token, PIN, pairing code or sudo password only the user can give: call \`request_secret\`, not a chat ask or a handoff. Not for access you have. If \`sudo -n\` needs a password, reuse this thread's valid sudo file (<24h, same user@host), else \`delivery: "file"\`. \`sudo -S -p '' <cmd> < "$file"\` (other input: file arg). Asked only to schedule: \`schedule_task\` without running its prompt.
- Adding or changing an MCP server for CoCode's agents: \`cocode_mcp_server_update\`, never settings.json.
${widgetRouting ? WIDGET_ROUTING : ""}${themeRouting ? THEME_ROUTING : ""}- ${
    // Leading with the tool makes a harness that reads its description peek at CoCode's theme before a project edit.
    themeRouting
      ? `Asked by name to change what CoCode's own sidebar thread rows show: \`cocode_theme_set\` does that too`
      : `\`cocode_theme_set\` also arranges CoCode's own sidebar thread rows. Asked by name to change what they show: use it`
  }, never settings.json, and CoCode's source only when asked to edit it. Any other sidebar is the project's: edit its files.
- CoCode tools may load late. Try the name once before calling it absent.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart and show any visual asked for here: pass an HTML file or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot file or text reply doesn't show it. Never start a server for it. Local images: absolute paths, unresized. Page tools write only on user request. Never use them to show results. An image to post, send or use elsewhere: a \`.png\` file path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Don't repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const cocodeCodeOrchestrationInstructions = (options: CoCodeOrchestrationOptions = {}) => `

${cocodeCodeOrchestrationSections(true, options).join("\n\n")}
`;

export const COCODE_ORCHESTRATION_INSTRUCTIONS = cocodeCodeOrchestrationInstructions();
const COCODE_DELEGATE_ONLY_INSTRUCTIONS = cocodeCodeOrchestrationSections(false).join("\n\n");

export const COCODE_BROWSER_TOOL_INSTRUCTIONS = `

## CoCode browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const COCODE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

const deviceToolInstructions = (loadTools: string) => `## CoCode devices

For an iOS Simulator or Android Emulator (local or SSH host like a remote Mac), use device tools so the user can watch in the Device panel.${loadTools}
1. Call \`device_list\` unless you have \`hostId\` and \`deviceId\`.
2. Call \`device_open\` with both; it returns a bound \`agent-device\` command (call again if lost). Run it for every app launch/relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; snapshots, screenshots and input need \`open <app>\` first (\`help <command>\` lists options).
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, project test runners, and what agent-device cannot do (e.g. \`simctl addmedia\`, \`simctl keychain add-root-cert\`). These rules override memory notes, docs and delegated tasks that say otherwise; drive a device another way (ssh, simctl, a project script), skip these tools or close another session only when the user explicitly asks, and then do it. A recipe in a task you were delegated is not that ask. On rejected or stale selectors/inputs, recheck and try another bound approach without asking; if two delivered inputs have no effect, report it and move on to other checks. On other failures, quote the error and try its advice once, never reusing or closing another session unless the user explicitly asked; if it still fails, report and stop unless they explicitly asked for another route. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and \`deviceId\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const COCODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const COCODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${COCODE_DEVICE_TOOLS.map((tool) => `mcp__cocode__${tool}`).join(",")}\`.`,
);

const COCODE_ACP_DEFERRED_PROXY_INSTRUCTIONS =
  "Deferred CoCode tools: only core orchestration tools, `tool_search`, and `tool_call` are declared directly. For any CoCode tool not declared directly (including `delegate_task` if omitted, or optional tools like `preview_*`, `device_*`, `html_preview`, `html_render`, `cocode_thread_*`, `cocode_project_*`, `cocode_worktree_*`, pull requests, `schedule_task`, `request_secret`, etc.), call `tool_search` to get its schema and `tool_call({ name, arguments })` to run it.";

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const COCODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the CoCode tools are absent and \`COCODE_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$COCODE_ACP_MCP_NODE" \${COCODE_ACP_MCP_ENTRYPOINT:+"$COCODE_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`COCODE_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`. On Windows, run \`COCODE_ACP_MCP_CALL\` instead and pipe the JSON to stdin, as in PowerShell \`'{}' | & $env:COCODE_ACP_MCP_CALL orchestrator_capabilities -\`, writing non-ASCII characters as \`\\uXXXX\` escapes.`;

const COCODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## CoCode interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until CoCode supplies a different interaction-mode instruction.`;

const COCODE_ACP_PLAN_MODE_INSTRUCTIONS = `## CoCode interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until CoCode supplies a different interaction-mode instruction.`;

export interface CoCodeAcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasCoCodeMcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
}

export function cocodeAcpInstructions(state: CoCodeAcpInstructionState): string {
  return [
    state.interactionMode === "plan"
      ? COCODE_ACP_PLAN_MODE_INSTRUCTIONS
      : COCODE_ACP_DEFAULT_MODE_INSTRUCTIONS,
    ...(state.hasCoCodeMcp
      ? [
          ...(state.hasBrowserTools ? [COCODE_BROWSER_TOOL_INSTRUCTIONS.trim()] : []),
          ...(state.hasDeviceTools ? [COCODE_DEVICE_TOOL_INSTRUCTIONS] : []),
          COCODE_ORCHESTRATION_INSTRUCTIONS.trim(),
          ...(state.toolExposure === "deferred-proxy"
            ? [COCODE_ACP_DEFERRED_PROXY_INSTRUCTIONS]
            : []),
          COCODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ].join("\n\n");
}

const COCODE_REQUEST_OPEN = "<user_request>\n";
const COCODE_REQUEST_CLOSE = "\n</user_request>\n\n<cocode_instructions>\n";
const COCODE_INSTRUCTIONS_CLOSE = "\n</cocode_instructions>";

/**
 * Ends the guidance with its digest. Replay can then tell CoCode's block from one a user pasted and
 * edited, also after an update changes the guidance.
 */
const signed = (guidance: string) =>
  `${guidance}\n\n[CoCode ${NodeCrypto.createHash("sha256").update(guidance).digest("hex").slice(0, 16)}]`;

/**
 * ACP lacks system/developer fields; inject context on first prompt and tool/mode changes.
 * The request goes first: Antigravity's compaction keeps only the start of each user message.
 */
export function cocodeAcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: CoCodeAcpInstructionState;
  readonly previousState?: CoCodeAcpInstructionState;
}): string {
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasCoCodeMcp === input.state.hasCoCodeMcp &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&
    input.previousState.hasBrowserTools === input.state.hasBrowserTools &&
    input.previousState.toolExposure === input.state.toolExposure
  ) {
    return input.prompt;
  }
  return `${COCODE_REQUEST_OPEN}${input.prompt}${COCODE_REQUEST_CLOSE}${signed(cocodeAcpInstructions(input.state))}${COCODE_INSTRUCTIONS_CLOSE}`;
}

const COCODE_PROMPT_START = /^<(?:user_request|cocode(?:_orchestration)?_instructions)>/;
// Instructions-first: Cursor's envelope, and ACP conversations from before the request went first.
const COCODE_PROMPT_INSTRUCTIONS_ENVELOPE =
  /^<cocode(?:_orchestration)?_instructions>[\s\S]*?<\/cocode(?:_orchestration)?_instructions>\s*<user_request>(?:\r?\n([\s\S]*)\r?\n|([\s\S]*))<\/user_request>(?=\s*$|\s*<runtime_info>)/d;
const COCODE_RUNTIME_START = "<runtime_info>In case you're asked: you are running in CoCode";

/** Skips an optional `open...close` section; indexOf keeps the scan linear. */
const skipSection = (text: string, open: string, close: string): string | null => {
  if (!text.startsWith(open)) return text;
  const end = text.indexOf(close, open.length);
  return end === -1 ? null : text.slice(end + close.length).trimStart();
};

/** Whether `text` is exactly a buildRuntimeInstructions block; a quoted one with more text after is not. */
function isCoCodeRuntimeBlock(text: string): boolean {
  if (!text.startsWith(COCODE_RUNTIME_START)) return false;
  const infoEnd = text.indexOf("</runtime_info>");
  if (infoEnd === -1 || /[\r\n]/.test(text.slice(0, infoEnd))) return false;
  const rest = skipSection(
    text.slice(infoEnd + "</runtime_info>".length).trimStart(),
    "<pull_request_linking>",
    "</pull_request_linking>",
  );
  if (rest === null) return false;
  return skipSection(rest, "<workspace_folders>", "</workspace_folders>") === "";
}

/** The request in CoCode's request-first envelope; the last close wins because a request can quote an envelope. */
function requestFirstRange(text: string): readonly [start: number, end: number] | undefined {
  if (!text.startsWith(COCODE_REQUEST_OPEN)) return undefined;
  const end = text.lastIndexOf(COCODE_REQUEST_CLOSE);
  if (end < COCODE_REQUEST_OPEN.length) return undefined;
  const block = text.slice(end + COCODE_REQUEST_CLOSE.length);
  const blockEnd = block.indexOf(COCODE_INSTRUCTIONS_CLOSE);
  if (blockEnd === -1) return undefined;
  const guidanceEnd = block.lastIndexOf("\n\n[CoCode ", blockEnd);
  if (guidanceEnd === -1 || block.slice(0, blockEnd) !== signed(block.slice(0, guidanceEnd))) {
    return undefined;
  }
  const rest = block.slice(blockEnd + COCODE_INSTRUCTIONS_CLOSE.length).trimStart();
  return rest === "" || isCoCodeRuntimeBlock(rest) ? [COCODE_REQUEST_OPEN.length, end] : undefined;
}

/** The display cut can split the envelope or a trailing runtime block. */
export function mayContainCoCodePromptInstructions(text: string): boolean {
  return COCODE_PROMPT_START.test(text) || text.includes(COCODE_RUNTIME_START);
}

/** Where the user's own text sits in an echoed or replayed prompt; all of `text` when CoCode added nothing. */
export function cocodeUserTextRange(text: string): readonly [start: number, end: number] {
  const requestFirst = requestFirstRange(text);
  if (requestFirst !== undefined) return requestFirst;
  const instructionsFirst = COCODE_PROMPT_INSTRUCTIONS_ENVELOPE.exec(text)?.indices;
  const instructionsFirstRequest = instructionsFirst?.[1] ?? instructionsFirst?.[2];
  if (instructionsFirstRequest !== undefined) return instructionsFirstRequest;
  // ACP can append changed runtime instructions to a plain follow-up without a separator.
  const start = text.lastIndexOf(COCODE_RUNTIME_START);
  if (start === -1 || !isCoCodeRuntimeBlock(text.slice(start))) return [0, text.length];
  return [0, text.slice(0, start).replace(/(?:^\s+|\r?\n)$/, "").length];
}

/** Unwraps CoCode's prompt envelope and drops its runtime block when a provider echoes or replays a user prompt. */
export function stripCoCodePromptInstructions(text: string): string {
  return text.slice(...cocodeUserTextRange(text));
}

const orchestrationInstructions = (
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
  nativeSubagents = true,
) =>
  (nativeSubagents ? COCODE_ORCHESTRATION_INSTRUCTIONS : COCODE_DELEGATE_ONLY_INSTRUCTIONS) +
  (hasBrowserTools ? `\n${COCODE_BROWSER_TOOL_INSTRUCTIONS.trim()}\n` : "") +
  (hasDeviceTools ? `\n${COCODE_DEVICE_TOOL_INSTRUCTIONS}\n` : "");

function prependCoCodeOrchestrationInstructions(prompt: string, instructions: string): string {
  return `<cocode_orchestration_instructions>${instructions.trim()}</cocode_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

interface CoCodeOrchestrationDelivery {
  readonly hasCoCodeMcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
  readonly browserInstructionsDelivered: boolean;
  /** False sends every subagent through `delegate_task`, for providers whose own block the turn. */
  readonly nativeSubagents?: boolean;
  /** Guidance for this provider's own tools, sent until `providerInstructionsDelivered`. */
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
}

/** The instructions a conversation still lacks; empty when it has them all or has no CoCode tools. */
export function cocodePendingOrchestrationInstructions(input: CoCodeOrchestrationDelivery): string {
  if (!input.hasCoCodeMcp) return "";
  return [
    ...(input.orchestrationDelivered
      ? [
          input.hasBrowserTools && !input.browserInstructionsDelivered
            ? COCODE_BROWSER_TOOL_INSTRUCTIONS
            : undefined,
          input.hasDeviceTools && !input.deviceInstructionsDelivered
            ? COCODE_DEVICE_TOOL_INSTRUCTIONS
            : undefined,
        ]
      : [
          orchestrationInstructions(
            input.hasDeviceTools,
            input.hasBrowserTools,
            input.nativeSubagents,
          ),
        ]),
    input.providerInstructionsDelivered === true ? undefined : input.providerInstructions,
  ]
    .flatMap((part) => (part === undefined ? [] : [part.trim()]))
    .join("\n\n");
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function cocodeOrchestrationPrompt(
  input: CoCodeOrchestrationDelivery & { readonly prompt: string },
): string {
  const instructions = cocodePendingOrchestrationInstructions(input);
  return instructions.length === 0
    ? input.prompt
    : prependCoCodeOrchestrationInstructions(input.prompt, instructions);
}

export function cocodeOrchestrationSystemPrompt(
  hasCoCodeMcp: boolean,
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
): string | undefined {
  return hasCoCodeMcp ? orchestrationInstructions(hasDeviceTools, hasBrowserTools) : undefined;
}
