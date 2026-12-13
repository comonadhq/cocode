import { useState } from "react";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
  type TimelineEntry,
} from "../session-logic";

function sameOptionalArray<T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
): boolean {
  return left === right || ((left?.length ?? 0) === 0 && (right?.length ?? 0) === 0);
}

function sameOptionalMap<K, V>(
  left: ReadonlyMap<K, V> | undefined,
  right: ReadonlyMap<K, V> | undefined,
): boolean {
  return left === right || ((left?.size ?? 0) === 0 && (right?.size ?? 0) === 0);
}

function sameInput(left: TimelineEntriesInput, right: TimelineEntriesInput): boolean {
  return (
    left.visibleTurnItems === right.visibleTurnItems &&
    sameOptionalArray(left.optimisticMessages, right.optimisticMessages) &&
    sameOptionalArray(left.anchoredMessages, right.anchoredMessages) &&
    sameOptionalMap(left.attachmentUrlById, right.attachmentUrlById) &&
    left.attempts === right.attempts &&
    left.nodes === right.nodes &&
    left.plans === right.plans
  );
}

interface ProjectedTimeline {
  readonly threadKey: string | null;
  readonly projection: TimelineEntriesProjection;
}

function createTimelineProjector() {
  let current: ProjectedTimeline | undefined;
  const byRows = new WeakMap<
    TimelineEntriesInput["visibleTurnItems"],
    WeakMap<ReadonlyArray<TimelineEntry>, ProjectedTimeline>
  >();
  return (
    threadKey: string | null,
    input: TimelineEntriesInput,
    remembered: ReadonlyArray<TimelineEntry> | null | undefined,
  ) => {
    if (current?.threadKey !== threadKey) {
      if (current && remembered !== undefined) {
        const { input: before, entries } = current.projection;
        if (
          entries.length > 0 &&
          before.optimisticMessages.length === 0 &&
          (before.anchoredMessages?.length ?? 0) === 0 &&
          (before.attachmentUrlById?.size ?? 0) === 0
        ) {
          byRows.set(before.visibleTurnItems, new WeakMap([[entries, current]]));
        }
      }
      current = remembered ? byRows.get(input.visibleTurnItems)?.get(remembered) : undefined;
    }
    const previous = current?.threadKey === threadKey ? current.projection : null;
    if (previous && sameInput(previous.input, input)) return previous.entries;
    const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(input, previous);
    current = { threadKey, projection };
    return projection.entries;
  };
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  timelineInput: TimelineEntriesInput,
  remembered?: ReadonlyArray<TimelineEntry> | null,
): TimelineEntriesProjection["entries"] {
  const [project] = useState(createTimelineProjector);
  return project(threadKey, timelineInput, remembered);
}
