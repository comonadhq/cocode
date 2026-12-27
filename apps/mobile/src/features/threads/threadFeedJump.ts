import type { MessageId } from "@cocode/contracts/baseSchemas";
import {
  threadFeedEntryMatchesSource,
  type ThreadFeedEntry,
} from "@cocode/client-runtime/work-log/thread-feed";

export function matchesJumpSource(
  entry: Parameters<typeof threadFeedEntryMatchesSource>[0],
  sourceId: string,
) {
  return (
    threadFeedEntryMatchesSource(entry, sourceId) ||
    entry.activities?.some(({ projectedItem }) => String(projectedItem.item.id) === sourceId) ===
      true
  );
}

export function collapsedActivityParent(
  feed: readonly ThreadFeedEntry[],
  presented: readonly ThreadFeedEntry[],
  sourceId: string,
) {
  for (const entry of feed) {
    if (entry.type !== "activity-group") continue;
    const activity = entry.activities.find(
      ({ projectedItem }) => String(projectedItem.item.id) === sourceId,
    );
    if (!activity) continue;
    const ordinal = activity.projectedItem.item.ordinal;
    return presented.find(
      (row) =>
        (row.type === "work-toggle" || row.type === "run-fold") &&
        !row.expanded &&
        row.historyEndOrdinal !== undefined &&
        row.historyEndOrdinal >= ordinal &&
        row.runId === entry.runId,
    );
  }
  return undefined;
}

export function jumpDisplay(revealedMessageId: MessageId | null) {
  return { revealedMessageId, revealSourceId: revealedMessageId };
}
export function settledJumpIndex(index: number | null, expanding: boolean) {
  return index === -1 && expanding ? null : index;
}
