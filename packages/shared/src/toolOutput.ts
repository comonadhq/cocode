import type { RemovedThreadAttachment } from "@cocode/contracts/threadAttachments";
import * as Schema from "effect/Schema";
import {
  ChatAttachmentId,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@cocode/contracts/chatAttachment";
import * as Predicate from "effect/Predicate";

import {
  HTML_RENDER_TOOL_NAME,
  readHtmlRenderReference,
  type HtmlRenderReference,
} from "./htmlRender.ts";
import {
  claudeMcpToolName,
  MCP_APP_OUTPUT_KEY,
  readMcpAppReference,
  type McpAppReference,
} from "./mcpApp.ts";
import { resolveCoCodeMcpToolId } from "./cocodeMcpToolPresentation.ts";

export const SEND_TO_USER_TOOL_NAME = "send_to_user";
/** How a captain speaks to the user; in its thread nothing else it writes is shown. */
export const MESSAGE_USER_TOOL_NAME = "message_user";
export const USER_STATUS_UPDATE_TOOL_NAME = "user_status_update";
/** Starts the id of the timeline marker for a thread that became, or stopped being, a captain. */
export const CAPTAIN_ROLE_ITEM_PREFIX = "turn-item:captain-role:";
const HOME_WIDGET_SET_TOOL_NAME = "cocode_widget_set";
// 4,000 UTF-16 units stay inside MAX_PARSED_BYTES even as 3-byte characters.
export const SEND_TO_USER_MAX_LENGTH = 4_000;

const MAX_PARSED_BYTES = 16_384;
const MAX_METADATA_BYTES = 8_192;
const MAX_ID_LENGTH = 256;
const MAX_THREADS = 100;
const MAX_PULL_REQUEST_ITEMS = 100;
const MAX_CONTENT_BLOCKS = 32;
const MAX_ENVELOPE_DEPTH = 4;
const MAX_ENVELOPE_NODES = 128;
const encoder = new TextEncoder();
const NON_ASCII = /[\u0080-\uffff]/;
const JSON_ENVELOPE_START = /^[\t\n\r ]*[{["]/;
// Antigravity's terminal tool prefixes an `acp-mcp-call` result's stdout with timestamps and exit status.
const TERMINAL_OUTPUT_MARKER = "\nCommand output:\n";

interface ResultReadBudget {
  remainingBytes: number;
  remainingNodes: number;
  exceeded: boolean;
}

interface ResultEnvelope {
  data?: Record<PropertyKey, unknown>;
  failed: boolean;
}

export const THREAD_ATTACH_TOOL_NAME = "cocode_thread_attach";
export const PublishedThreadAttachment = Schema.Struct({
  id: ChatAttachmentId,
  type: Schema.Literals(["image", "file"]),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
  mimeType: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  caption: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type PublishedThreadAttachment = typeof PublishedThreadAttachment.Type;
export interface PublishedAttachmentsPayload {
  readonly attachments: ReadonlyArray<PublishedThreadAttachment>;
  readonly caption?: string;
}
const readPublished = Schema.decodeUnknownOption(
  Schema.Array(PublishedThreadAttachment).check(Schema.isMaxLength(8)),
);

interface CompactToolOutput {
  publishedAttachments?: ReadonlyArray<PublishedThreadAttachment>;
  caption?: string;
  isError?: true;
  threadId?: string;
  /** The link a call that wrote to or launched `threadId` returned, which names its environment. */
  link?: string;
  messageId?: string;
  taskId?: string;
  scheduledTaskId?: string;
  status?: "rolled_back";
  htmlRender?: HtmlRenderReference;
  [MCP_APP_OUTPUT_KEY]?: McpAppReference;
  thread?: { threadId: string; title?: string; link?: string };
  threads?: Array<{ threadId?: string; status?: "rolled_back" }>;
  linkedCount?: number;
  unlinkedCount?: number;
  created?: boolean;
  watching?: boolean;
  state?: "open" | "closed" | "merged";
  guides?: Array<{ outcome: "started" | "running" | "failed" }>;
  checks?: Array<{ rerun: boolean }>;
  sentMessage?: string;
  homeWidgetId?: string;
}

/** MCP servers can send empty `structuredContent` beside the real result in `content`. */
export function nonEmptyStructuredContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? undefined : value;
  return Predicate.isObject(value) && Object.keys(value).length === 0 ? undefined : value;
}

function readResult(value: unknown, budget: ResultReadBudget, depth = 0): ResultEnvelope {
  if (depth > MAX_ENVELOPE_DEPTH || budget.remainingNodes-- <= 0) {
    budget.exceeded = true;
    return { failed: false };
  }
  if (typeof value === "string") {
    if (value.length > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    const bytes = NON_ASCII.test(value) ? encoder.encode(value).byteLength : value.length;
    if (bytes > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    budget.remainingBytes -= bytes;
    if (!JSON_ENVELOPE_START.test(value)) return { failed: false };
    try {
      return readResult(JSON.parse(value), budget, depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CONTENT_BLOCKS) {
      budget.exceeded = true;
      return { failed: false };
    }
    let data: ResultEnvelope["data"];
    let failed = false;
    for (const entry of value) {
      const block = Predicate.isObject(entry) && entry.type === "content" ? entry.content : entry;
      const text = Predicate.isObject(block) ? block.text : undefined;
      const result = readResult(
        Predicate.isObject(text) ? (text.text ?? text) : text,
        budget,
        depth + 1,
      );
      data ??= result.data;
      failed ||= result.failed;
      if (budget.exceeded) break;
    }
    return { ...(data === undefined ? {} : { data }), failed };
  }
  if (!Predicate.isObject(value)) return { failed: false };
  const failed =
    value.isError === true ||
    value.is_error === true ||
    value._tag === "OrchestratorMcpFailure" ||
    value.error != null;
  const terminal = typeof value.output === "string" ? value.output : "";
  const marker = terminal.indexOf(TERMINAL_OUTPUT_MARKER);
  const content =
    nonEmptyStructuredContent(value.structuredContent) ??
    value.content ??
    (marker === -1 ? undefined : terminal.slice(marker + TERMINAL_OUTPUT_MARKER.length));
  if (content !== undefined) {
    const nested = readResult(content, budget, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: value, failed };
}

function boundedId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_ID_LENGTH || value.trim() === "") {
    return undefined;
  }
  return Array.from(value).join("");
}

// All or nothing: a partial list would make the summary report wrong counts.
function readEntries<T>(
  value: unknown,
  read: (entry: { readonly [key: string]: unknown }) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PULL_REQUEST_ITEMS) return undefined;
  const entries: T[] = [];
  for (const entry of value) {
    const compact = Predicate.isObject(entry) ? read(entry) : undefined;
    if (compact === undefined) return undefined;
    entries.push(compact);
  }
  return entries;
}

/** CoCode tools whose call writes to, launches or stops one other thread. */
export const THREAD_ACTION_TOOLS: ReadonlySet<string> = new Set([
  "cocode_thread_send",
  "cocode_thread_send_attachments",
  "cocode_thread_launch",
  "cocode_thread_interrupt",
]);

export function compactDynamicToolOutput(
  value: unknown,
  toolName?: string | null,
): CompactToolOutput | undefined {
  return compactOutput(value, toolName, false);
}

function compactOutput(
  value: unknown,
  toolName: string | null | undefined,
  deletedPublication: boolean,
): CompactToolOutput | undefined {
  const readsThread = resolveCoCodeMcpToolId(toolName) === "cocode_thread_read";
  const budget: ResultReadBudget = {
    // Thread-read pages can exceed the generic envelope budget before JSON escaping.
    remainingBytes: readsThread ? 128 * 1024 : MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(value, budget);
  const output: CompactToolOutput = result.failed ? { isError: true } : {};
  const data = budget.exceeded ? undefined : result.data;
  if (data !== undefined) {
    if (Array.isArray(data.publishedAttachments) && data.publishedAttachments.length <= 8) {
      const files = readPublished(data.publishedAttachments);
      if (files._tag === "Some") {
        output.publishedAttachments = files.value;
      }
    }
    if (
      (output.publishedAttachments !== undefined || deletedPublication) &&
      typeof data.caption === "string" &&
      data.caption.length <= 500
    )
      output.caption = data.caption;
    for (const key of ["threadId", "messageId", "taskId", "scheduledTaskId"] as const) {
      const id = boundedId(data[key]);
      if (id !== undefined) output[key] = id;
    }
    if (
      THREAD_ACTION_TOOLS.has(resolveCoCodeMcpToolId(toolName) ?? "") &&
      typeof data.link === "string" &&
      data.link.length <= 2048
    ) {
      output.link = data.link;
    }
    if (data.status === "rolled_back") output.status = "rolled_back";
    for (const key of ["linkedCount", "unlinkedCount"] as const) {
      const count = data[key];
      if (typeof count === "number" && Number.isSafeInteger(count)) output[key] = count;
    }
    if (typeof data.created === "boolean") output.created = data.created;
    if (typeof data.watching === "boolean") output.watching = data.watching;
    if (data.state === "open" || data.state === "closed" || data.state === "merged") {
      output.state = data.state;
    }
    const guides = readEntries(data.guides, (entry) =>
      entry.outcome === "started" || entry.outcome === "running" || entry.outcome === "failed"
        ? ({ outcome: entry.outcome } as const)
        : undefined,
    );
    if (guides !== undefined) output.guides = guides;
    const checks = readEntries(data.checks, (entry) =>
      typeof entry.rerun === "boolean" ? { rerun: entry.rerun } : undefined,
    );
    if (checks !== undefined) output.checks = checks;
    if (
      typeof data.sentMessage === "string" &&
      data.sentMessage.trim() !== "" &&
      data.sentMessage.length <= SEND_TO_USER_MAX_LENGTH
    ) {
      output.sentMessage = data.sentMessage;
    }
    // The wire carries this compact form, which clients compact again.
    const homeWidgetId = boundedId(
      Predicate.isObject(data.widget) ? data.widget.id : data.homeWidgetId,
    );
    if (homeWidgetId !== undefined) output.homeWidgetId = homeWidgetId;
    const htmlRender = readHtmlRenderReference(data.htmlRender);
    if (htmlRender !== undefined) output.htmlRender = htmlRender;
    const mcpApp = readMcpAppReference(data[MCP_APP_OUTPUT_KEY]);
    if (mcpApp !== undefined) output[MCP_APP_OUTPUT_KEY] = mcpApp;
    const thread = Predicate.isObject(data.thread) ? data.thread : undefined;
    const nestedThreadId = boundedId(thread?.threadId);
    if (nestedThreadId !== undefined) {
      output.thread = { threadId: nestedThreadId };
      if (readsThread && !result.failed && thread !== undefined) {
        const title = typeof thread.title === "string" ? thread.title.trim() : "";
        if (title.length > 0 && title.length <= 1024) output.thread.title = title;
        if (typeof thread.link === "string" && thread.link.length <= 2048) {
          output.thread.link = thread.link;
        }
      }
    }

    if (Array.isArray(data.threads)) {
      let complete = data.threads.length <= MAX_THREADS;
      const threads: NonNullable<CompactToolOutput["threads"]> = [];
      if (complete) {
        for (const entry of data.threads) {
          if (!Predicate.isObject(entry)) {
            complete = false;
            break;
          }
          const threadId = boundedId(entry.threadId);
          const rolledBack = entry.status === "rolled_back";
          if (threadId === undefined && !rolledBack) {
            complete = false;
            break;
          }
          threads.push({
            ...(threadId === undefined ? {} : { threadId }),
            ...(rolledBack ? { status: "rolled_back" as const } : {}),
          });
        }
      }
      if (complete) output.threads = threads;
      else {
        // Partial batches or top-level ids make the summary parser report a false creation count.
        delete output.threadId;
        delete output.status;
      }
    }
  }
  if (Object.keys(output).length === 0) return undefined;
  const oversized = () => encoder.encode(JSON.stringify(output)).byteLength > MAX_METADATA_BYTES;
  if (!oversized()) {
    return output;
  }
  if (output.publishedAttachments) {
    const batch = {
      publishedAttachments: output.publishedAttachments,
      ...(output.isError ? { isError: true as const } : {}),
    };
    if (encoder.encode(JSON.stringify(batch)).byteLength <= MAX_METADATA_BYTES) return batch;
    delete output.publishedAttachments;
    delete output.caption;
  }
  delete output.threads;
  delete output.threadId;
  delete output.link;
  delete output.status;
  delete output.guides;
  delete output.checks;
  const app = output[MCP_APP_OUTPUT_KEY];
  if (app?.csp !== undefined && oversized()) {
    const { csp: _csp, ...rest } = app;
    output[MCP_APP_OUTPUT_KEY] = rest;
  }
  if (oversized()) delete output[MCP_APP_OUTPUT_KEY];
  if (readsThread && output.thread && oversized()) {
    output.thread = { threadId: output.thread.threadId };
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

// OpenCode 2 Code Mode reports a script's nested CoCode tool calls as one item with the script's result.
export const OPENCODE_CODE_MODE_TOOL_NAME = "execute";

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): HtmlRenderReference | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveCoCodeMcpToolId(item.toolName) !== HTML_RENDER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.htmlRender;
}

const isSentMessageTool = (toolName: string | null | undefined): boolean => {
  const id = resolveCoCodeMcpToolId(toolName);
  return id === SEND_TO_USER_TOOL_NAME || id === MESSAGE_USER_TOOL_NAME;
};

/** The text `send_to_user` or `message_user` showed the user, which clients render as the agent's own words. */
export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME && !isSentMessageTool(item.toolName)) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.sentMessage;
}

/** The thread-owned file `preview_recording_stop` stored for the agent. */
export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveCoCodeMcpToolId(item.toolName) !== "preview_recording_stop") return undefined;
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(item.output, budget);
  return result.failed || budget.exceeded ? undefined : boundedId(result.data?.id);
}

interface PublicationItem {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}

export function publishedAttachmentsFromToolItem(
  item: PublicationItem,
): PublishedAttachmentsPayload | undefined {
  return publicationPayload(item);
}

export function publishedAttachmentsTimelineFromToolItem(
  item: PublicationItem & {
    readonly removedAttachments?: ReadonlyArray<RemovedThreadAttachment> | undefined;
  },
) {
  return publicationPayload(item, item.removedAttachments);
}

function publicationPayload(
  item: PublicationItem,
  removed?: ReadonlyArray<RemovedThreadAttachment>,
) {
  const isDirectAttach = resolveCoCodeMcpToolId(item.toolName) === THREAD_ATTACH_TOOL_NAME;
  const isCodeMode = item.toolName === OPENCODE_CODE_MODE_TOOL_NAME;
  if (!isDirectAttach && !isCodeMode) return undefined;
  const removedAttachments = removed?.filter(({ key }) => key.startsWith("attachment:"));
  const output = compactOutput(
    item.output,
    item.toolName,
    isDirectAttach && !!removedAttachments?.length,
  );
  if (output?.isError) return undefined;
  const attachments = output?.publishedAttachments;
  if (
    !attachments?.length &&
    !(removedAttachments?.length && (isDirectAttach || attachments !== undefined))
  )
    return undefined;
  return {
    attachments: attachments ?? [],
    ...(removedAttachments?.length ? { removedAttachments } : {}),
    ...(output?.caption === undefined ? {} : { caption: output.caption }),
  };
}

/**
 * Compact structured result a CoCode MCP tool carries on its turn item.
 * Preserves every metadata field clients, summaries, and attachment retention read.
 */
export function compactCoCodeMcpToolOutput(
  toolName: string | null | undefined,
  value: unknown,
): Record<string, unknown> | undefined {
  const resolved = resolveCoCodeMcpToolId(toolName);
  const compact = compactDynamicToolOutput(value, resolved);
  if (
    resolved === null &&
    toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    !compact?.publishedAttachments
  )
    return undefined;
  if (resolved === "preview_recording_stop" && !compact?.isError) {
    const recordingId = previewRecordingIdFromToolItem({ toolName: resolved, output: value });
    if (recordingId !== undefined) {
      return { ...compact, id: recordingId };
    }
  }
  return compact === undefined ? undefined : { ...compact };
}

/** Accept app references only when server and tool match the item, so tools cannot impersonate another app source. */
export function mcpAppFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): McpAppReference | undefined {
  // Valid MCP app tool names always carry a server qualifier (`server.tool` or `mcp__server__tool`).
  const toolName = item.toolName;
  if (
    item.output == null ||
    !toolName ||
    (!toolName.includes(".") && !toolName.startsWith("mcp__"))
  ) {
    return undefined;
  }
  const app = compactDynamicToolOutput(item.output)?.[MCP_APP_OUTPUT_KEY];
  return app !== undefined &&
    (toolName === `${app.server}.${app.tool}` ||
      toolName === claudeMcpToolName(app.server, app.tool))
    ? app
    : undefined;
}

// A superset of every needle below, so most outputs are rejected by this single scan.
const FAILURE_HINT =
  /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

/** Some providers report completion even when command output describes a failure. */
export function toolOutputIndicatesFailure(text: string): boolean {
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /^[ \t]*(?:(?:command|process)[ \t]+)?exit(?:ed)? with code[ \t]+[1-9]\d*\.?[ \t]*\r?$/im.test(
        text,
      ) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

/** A reported exit code or an explicit result outranks text in the output. */
export function commandIndicatesFailure(command: {
  readonly exitCode?: number | undefined;
  readonly outputIndicatesFailure?: boolean | undefined;
  readonly output?: string | undefined;
}): boolean {
  if (command.exitCode !== undefined) return command.exitCode !== 0;
  if (command.outputIndicatesFailure !== undefined) return command.outputIndicatesFailure;
  const output = command.output ?? "";
  // Exit markers print last, so check the tail as well as the head.
  return (
    toolOutputIndicatesFailure(output.slice(0, 32_768)) ||
    (output.length > 32_768 && toolOutputIndicatesFailure(output.slice(-32_768)))
  );
}

export interface ToolOutputImage {
  readonly mimeType: string;
  readonly data?: string;
}

/** Raster types only, so agent SVG/HTML cannot be served inline. */
export function readToolOutputImage(block: unknown): ToolOutputImage | null {
  if (!Predicate.isObject(block) || block.type !== "image") return null;
  const source = Predicate.isObject(block.source) ? block.source : undefined;
  if (source !== undefined && source.type !== "base64") return null;
  const mimeType = source === undefined ? block.mimeType : source.media_type;
  const data = source === undefined ? block.data : source.data;
  if (typeof mimeType !== "string" || !isProviderSendTurnSupportedImageMimeType(mimeType)) {
    return null;
  }
  const image = { mimeType: mimeType.toLowerCase() };
  return typeof data === "string" ? { ...image, data } : image;
}

function outputBlocks(value: unknown): ReadonlyArray<unknown> {
  if (Array.isArray(value)) return value;
  if (Predicate.isObject(value) && Array.isArray(value.content)) return value.content;
  return [value];
}

export function base64DecodedLength(encoded: string): number {
  let length = encoded.length;
  while (length > 0 && encoded.charCodeAt(length - 1) === 0x3d) length -= 1;
  return Math.floor((length * 3) / 4);
}

export const MAX_TOOL_OUTPUT_IMAGES = 8;

export const MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH =
  Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4;

export function toolOutputImageBlocks(value: unknown): ReadonlyArray<unknown> {
  const blocks: unknown[] = [];
  for (const block of outputBlocks(value)) {
    if (readToolOutputImage(block) === null) continue;
    blocks.push(block);
    if (blocks.length === MAX_TOOL_OUTPUT_IMAGES) break;
  }
  return blocks;
}

/** Order defines the shared tool-output-image asset index. */
export function toolOutputImages(value: unknown): ReadonlyArray<ToolOutputImage> {
  return toolOutputImageBlocks(value).flatMap((block) => readToolOutputImage(block) ?? []);
}

export function mcpToolResultOutput(result: {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}): unknown {
  const structuredContent = nonEmptyStructuredContent(result.structuredContent);
  if (structuredContent != null && toolOutputImages(result.content).length > 0) {
    return { content: result.content, structuredContent };
  }
  return structuredContent ?? result.content;
}

export function omitToolOutputImageData(
  value: unknown,
  omitsIndex: (index: number) => boolean = () => true,
): unknown {
  let index = -1;
  const omit = (block: unknown) => {
    const image = readToolOutputImage(block);
    if (image === null) return block;
    index += 1;
    return image.data === undefined || !omitsIndex(index)
      ? block
      : { type: "image", mimeType: image.mimeType };
  };
  if (Array.isArray(value)) return value.map(omit);
  if (Predicate.isObject(value) && Array.isArray(value.content)) {
    return { ...value, content: value.content.map(omit) };
  }
  return omit(value);
}

const MAX_FILE_REFERENCE_DEPTH = 32;

/** Drops a stored file's reference from each envelope that `readResult` can read it in. */
export function omitToolOutputFile(value: unknown, attachmentId: string, depth = 0): unknown {
  if (depth > MAX_FILE_REFERENCE_DEPTH) return value;
  const next = (nested: unknown) => omitToolOutputFile(nested, attachmentId, depth + 1);
  if (typeof value === "string") {
    if (!value.includes(attachmentId)) return value;
    const marker = value.indexOf(TERMINAL_OUTPUT_MARKER);
    const start = marker === -1 ? 0 : marker + TERMINAL_OUTPUT_MARKER.length;
    const body = value.slice(start);
    if (!JSON_ENVELOPE_START.test(body)) return value;
    try {
      return value.slice(0, start) + JSON.stringify(next(JSON.parse(body)));
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map(next);
  if (!Predicate.isObject(value)) return value;
  if (value.id === attachmentId) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      if (key === "publishedAttachments" && Array.isArray(entry)) {
        const kept = entry.filter((file) => !Predicate.isObject(file) || file.id !== attachmentId);
        return [[key, kept]];
      }
      return key === "htmlRender" &&
        Predicate.isObject(entry) &&
        entry.attachmentId === attachmentId
        ? []
        : [[key, next(entry)]];
    }),
  );
}

const SAVED_SCREENSHOT_PATH =
  /[\\/](?:userdata|dev)[\\/]browser-artifacts[\\/](browser-screenshot-[a-z0-9-]+\.png)$/;

export const savedScreenshotName = (path: string) => SAVED_SCREENSHOT_PATH.exec(path)?.[1];

const SCREENSHOT_FILE_KEY = /^saved-screenshot:(browser-screenshot-[a-z0-9-]+\.png)$/;

/** The file that the attachment key of a reply names. The key of a tool row names the row. */
export const screenshotFileOf = (key: string) => SCREENSHOT_FILE_KEY.exec(key)?.[1];

export function deletedScreenshotAt<Removed extends { readonly key: string }>(
  path: string,
  removed: ReadonlyArray<Removed> | undefined,
): Removed | undefined {
  const file = savedScreenshotName(path);
  return file === undefined
    ? undefined
    : removed?.find(({ key }) => screenshotFileOf(key) === file);
}

const screenshotPathIn = (value: unknown) =>
  Predicate.isObject(value) &&
  typeof value.screenshotPath === "string" &&
  SAVED_SCREENSHOT_PATH.test(value.screenshotPath)
    ? value.screenshotPath
    : undefined;

/** The file `preview_snapshot` saved. Another tool can name any path, so its result is not read. */
export function savedScreenshotPath(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveCoCodeMcpToolId(item.toolName) !== "preview_snapshot") return undefined;
  return (
    screenshotPathIn(item.output) ??
    (Predicate.isObject(item.output) ? screenshotPathIn(item.output.structuredContent) : undefined)
  );
}

const textOf = (block: unknown) =>
  typeof block === "string"
    ? block
    : Predicate.isObject(block) && typeof block.text === "string"
      ? block.text
      : "";

function parsedObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return Predicate.isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Some providers give a `preview_snapshot` result only as text. Its path goes where each reader looks. */
export function withSavedScreenshotPath<
  Item extends {
    readonly type: string;
    readonly toolName?: string | null | undefined;
    readonly output?: unknown;
  },
>(item: Item): Item {
  if (
    item.type !== "dynamic_tool" ||
    resolveCoCodeMcpToolId(item.toolName) !== "preview_snapshot" ||
    savedScreenshotPath({ toolName: item.toolName, output: item.output }) !== undefined
  ) {
    return item;
  }
  const saved = outputBlocks(item.output)
    .flatMap((block) => textOf(block).split("\n"))
    .filter((text) => text.includes('"screenshotPath"'))
    .map(parsedObject)
    .find((result) => screenshotPathIn(result) !== undefined);
  if (saved === undefined) return item;
  const { screenshotPath, title } = saved;
  const structuredContent = { screenshotPath, ...(title === undefined ? {} : { title }) };
  return {
    ...item,
    output: Predicate.isObject(item.output)
      ? { ...item.output, structuredContent }
      : {
          content: Array.isArray(item.output)
            ? item.output
            : [{ type: "text", text: textOf(item.output) }],
          structuredContent,
        },
  };
}

export function omitSavedScreenshotPath(output: unknown): unknown {
  if (!Predicate.isObject(output)) return output;
  const { screenshotPath: _saved, ...rest } = output;
  return Predicate.isObject(rest.structuredContent)
    ? { ...rest, structuredContent: omitSavedScreenshotPath(rest.structuredContent) }
    : rest;
}

/** The widget `cocode_widget_set` saved, which clients show as a card the user can place. */
export function homeWidgetIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveCoCodeMcpToolId(item.toolName) !== HOME_WIDGET_SET_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.homeWidgetId;
}
