import type { OrchestrationV2TurnItem } from "@cocode/contracts/orchestrationV2";
import { MCP_APP_OUTPUT_KEY } from "@cocode/shared/mcpApp";
import {
  type AttachmentRecord,
  attachmentKindFromToolName,
  attachmentsOf,
  shownImagesOf,
} from "@cocode/shared/threadAttachments";

const repeatsItsMessage = ({ type }: OrchestrationV2TurnItem) =>
  type === "user_message" || type === "assistant_message";

export function attachmentCountOf(record: AttachmentRecord): number {
  if ("role" in record) return attachmentsOf(record).length + shownImagesOf(record).length;
  return repeatsItsMessage(record) ? 0 : attachmentsOf(record).length;
}

export const canHoldStoredFile = (type: string, toolName: string | null) =>
  type === "user_input_request" ||
  (type === "dynamic_tool" && attachmentKindFromToolName(toolName) !== "image");

export function sharedStart(files: ReadonlyArray<string>): string | null {
  const sorted = files.toSorted();
  const [first, last] = [sorted[0], sorted.at(-1)];
  if (first === undefined || last === undefined) return null;
  const end = [...first].findIndex((character, index) => character !== last[index]);
  return end === -1 ? first : first.slice(0, end);
}

const payloadText = (path: string) =>
  `CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '${path}') END`;

/** SQLite uses the attachment indexes only for a read that spells these the same way. */
export const ITEM_ATTACHMENT_TIME = `COALESCE(
  ${payloadText("$.completedAt")}, ${payloadText("$.startedAt")}, updated_at
)`;
export const ITEM_TOOL_NAME = payloadText("$.toolName");
export const ITEM_IMAGE_PATH = `COALESCE(
  ${payloadText("$.viewedImagePath")},
  ${payloadText("$.output.savedPath")},
  ${payloadText("$.output.screenshotPath")},
  ${payloadText("$.output.structuredContent.screenshotPath")}
)`;
export const NAMES_UNLISTED_FILE = `type = 'dynamic_tool' AND inline_work_output = 1 AND (
  instr(payload_json, '${MCP_APP_OUTPUT_KEY}') > 0
  OR attachment_count = 0 AND instr(payload_json, 'browser-artifacts') > 0
)`;
export const namesNoFileIn = (payload: string) =>
  `entry_key GLOB 'attachment:*' AND instr(${payload}, substr(entry_key, 12)) = 0`;
export const LOCAL_LAUNCHING_THREAD = `CASE
  WHEN json_valid(payload_json) AND json_extract(payload_json, '$.launchedFrom.environmentId') IS NULL
  THEN json_extract(payload_json, '$.launchedFrom.threadId')
END`;
