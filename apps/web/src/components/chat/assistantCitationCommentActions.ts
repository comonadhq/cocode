export function citationCommentAction(
  event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  canSend: boolean,
) {
  if (event.key !== "Enter" || event.shiftKey || event.altKey) return null;
  return canSend && (event.metaKey || event.ctrlKey) ? "send" : "save";
}
