import type { OrchestrationV2TurnItem } from "@cocode/contracts/orchestrationV2";
import {
  type AttachmentRecord,
  attachmentsOf,
  shownImagesOf,
} from "@cocode/shared/threadAttachments";

const repeatsItsMessage = ({ type }: OrchestrationV2TurnItem) =>
  type === "user_message" || type === "assistant_message";

export function attachmentCountOf(record: AttachmentRecord): number {
  if ("role" in record) return attachmentsOf(record).length + shownImagesOf(record).length;
  return repeatsItsMessage(record) ? 0 : attachmentsOf(record).length;
}
