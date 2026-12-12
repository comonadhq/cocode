type ThreadHistoryAutoLoadDirection = "up" | "down";

export interface ThreadHistoryAutoLoadBoundary {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly leadingItemId: string | null;
}

export interface ThreadHistoryAutoLoadViewport {
  readonly scrollOffset: number;
  readonly viewportSize: number;
  readonly contentSize: number;
  readonly timestampMs: number;
  readonly suppressed: boolean;
}

interface ThreadHistoryScrollSample {
  readonly offset: number;
  readonly contentSize: number;
  readonly timestampMs: number;
  readonly velocityPxPerSec: number;
}

export type ThreadHistoryAutoLoadState =
  | {
      readonly phase: "idle" | "paused-error";
      readonly lastScroll: ThreadHistoryScrollSample | null;
    }
  | {
      readonly phase: "requesting" | "loading" | "settling";
      readonly continueLoading: boolean;
      readonly consecutiveLoads: number;
      readonly leadingItemId: string | null;
      readonly startedAtMs: number;
      readonly lastScroll: ThreadHistoryScrollSample | null;
    };

export type ThreadHistoryAutoLoadAction = "scroll" | "intent-up" | "sync" | "layout-settled";

type ThreadHistoryAutoLoadEvent =
  | { readonly type: "reset" }
  | {
      readonly type: ThreadHistoryAutoLoadAction;
      readonly viewport: ThreadHistoryAutoLoadViewport;
      readonly boundary: ThreadHistoryAutoLoadBoundary;
    };

interface ThreadHistoryAutoLoadTransition {
  readonly state: ThreadHistoryAutoLoadState;
  readonly effect: "load" | null;
}

const THREAD_HISTORY_PREFETCH_VIEWPORTS = 1.25;
const THREAD_HISTORY_MIN_PREFETCH_DISTANCE_PX = 700;
const THREAD_HISTORY_MAX_PREFETCH_VIEWPORTS = 3;
const THREAD_HISTORY_MAX_PREFETCH_DISTANCE_PX = 2_400;
const THREAD_HISTORY_MAX_SCROLL_PREFETCH_RATIO = 0.65;
const THREAD_HISTORY_VELOCITY_LOOKAHEAD_SECONDS = 0.6;
const THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS = 4;
export const THREAD_HISTORY_LOAD_START_TIMEOUT_MS = 1_500;
export const THREAD_HISTORY_SETTLE_TIMEOUT_MS = 500;

const MAX_TRACKED_VELOCITY_PX_PER_SEC = 8_000;
const VELOCITY_RESET_GAP_MS = 400;
const MIN_VELOCITY_SAMPLE_DT_MS = 8;
const SCROLL_DELTA_EPSILON_PX = 1;
const CONTENT_RESIZE_EPSILON_PX = 2;
const PREPEND_ANCHOR_TOLERANCE_PX = 4;
const CONTINUATION_TOP_VIEWPORTS = 0.75;
const CONTINUATION_MIN_TOP_PX = 500;

export const INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE: ThreadHistoryAutoLoadState = {
  phase: "idle",
  lastScroll: null,
};

export function resolveThreadHistoryPrefetchDistance(
  viewportSize: number,
  speedPxPerSec = 0,
  maxScrollOffset?: number,
): number {
  const rawBase = Math.max(
    viewportSize * THREAD_HISTORY_PREFETCH_VIEWPORTS,
    THREAD_HISTORY_MIN_PREFETCH_DISTANCE_PX,
  );
  const base =
    maxScrollOffset !== undefined && Number.isFinite(maxScrollOffset) && maxScrollOffset > 0
      ? Math.min(rawBase, maxScrollOffset * THREAD_HISTORY_MAX_SCROLL_PREFETCH_RATIO)
      : rawBase;
  const max = Math.max(
    viewportSize * THREAD_HISTORY_MAX_PREFETCH_VIEWPORTS,
    THREAD_HISTORY_MAX_PREFETCH_DISTANCE_PX,
  );
  const clampedSpeed = Math.max(0, Math.min(MAX_TRACKED_VELOCITY_PX_PER_SEC, speedPxPerSec));
  return Math.min(max, base + clampedSpeed * THREAD_HISTORY_VELOCITY_LOOKAHEAD_SECONDS);
}

function clampScrollOffset(viewport: ThreadHistoryAutoLoadViewport): number {
  if (viewport.contentSize > 0) {
    const maxOffset = Math.max(0, viewport.contentSize - viewport.viewportSize);
    return Math.max(0, Math.min(maxOffset, viewport.scrollOffset));
  }
  return Math.max(0, viewport.scrollOffset);
}

function makeStillSample(viewport: ThreadHistoryAutoLoadViewport): ThreadHistoryScrollSample {
  return {
    offset: clampScrollOffset(viewport),
    contentSize: viewport.contentSize,
    timestampMs: viewport.timestampMs,
    velocityPxPerSec: 0,
  };
}

function advanceScrollSample(
  previous: ThreadHistoryScrollSample | null,
  viewport: ThreadHistoryAutoLoadViewport,
): {
  readonly sample: ThreadHistoryScrollSample;
  readonly direction: ThreadHistoryAutoLoadDirection | null;
} {
  if (previous === null) {
    return { sample: makeStillSample(viewport), direction: null };
  }
  const clampedOffset = clampScrollOffset(viewport);
  const deltaOffset = clampedOffset - previous.offset;
  const deltaContent = viewport.contentSize - previous.contentSize;
  const contentResized = Math.abs(deltaContent) > CONTENT_RESIZE_EPSILON_PX;
  // Native scroll anchoring moves the viewport by the height of the prepended rows.
  if (contentResized && Math.abs(deltaOffset - deltaContent) <= PREPEND_ANCHOR_TOLERANCE_PX) {
    return { sample: makeStillSample(viewport), direction: null };
  }
  const direction: ThreadHistoryAutoLoadDirection | null =
    deltaOffset < -SCROLL_DELTA_EPSILON_PX
      ? "up"
      : deltaOffset > SCROLL_DELTA_EPSILON_PX
        ? "down"
        : null;
  const dtMs = viewport.timestampMs - previous.timestampMs;
  let velocityPxPerSec = 0;
  if (!contentResized && dtMs > 0 && dtMs <= VELOCITY_RESET_GAP_MS) {
    const instant = (deltaOffset / Math.max(dtMs, MIN_VELOCITY_SAMPLE_DT_MS)) * 1_000;
    const clamped = Math.max(
      -MAX_TRACKED_VELOCITY_PX_PER_SEC,
      Math.min(MAX_TRACKED_VELOCITY_PX_PER_SEC, instant),
    );
    velocityPxPerSec = previous.velocityPxPerSec * 0.6 + clamped * 0.4;
  }
  return {
    sample: {
      offset: clampedOffset,
      contentSize: viewport.contentSize,
      timestampMs: viewport.timestampMs,
      velocityPxPerSec,
    },
    direction,
  };
}

export function transitionThreadHistoryAutoLoad(
  state: ThreadHistoryAutoLoadState,
  event: ThreadHistoryAutoLoadEvent,
): ThreadHistoryAutoLoadTransition {
  if (event.type === "reset") {
    return { state: INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, effect: null };
  }
  const { viewport, boundary, type } = event;
  if (viewport.viewportSize <= 0) return { state, effect: null };

  const movement =
    type === "scroll" && !viewport.suppressed
      ? advanceScrollSample(state.lastScroll, viewport)
      : null;
  const lastScroll = viewport.suppressed
    ? null
    : type === "layout-settled" || type === "intent-up"
      ? makeStillSample(viewport)
      : (movement?.sample ?? state.lastScroll);
  const idle: ThreadHistoryAutoLoadTransition = {
    state: { phase: "idle", lastScroll },
    effect: null,
  };
  if (boundary.error !== null) {
    return { state: { phase: "paused-error", lastScroll }, effect: null };
  }
  if (!boundary.hasMoreHistory)
    return { state: INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, effect: null };
  if (state.phase === "paused-error") return idle;

  const request = (consecutiveLoads: number): ThreadHistoryAutoLoadTransition => ({
    state: {
      phase: "requesting",
      leadingItemId: boundary.leadingItemId,
      continueLoading: true,
      consecutiveLoads,
      startedAtMs: viewport.timestampMs,
      lastScroll,
    },
    effect: "load",
  });

  if (state.phase === "requesting" || state.phase === "loading" || state.phase === "settling") {
    const continueLoading =
      state.continueLoading && !viewport.suppressed && movement?.direction !== "down";
    const next = { ...state, continueLoading, lastScroll };
    const advanced = boundary.leadingItemId !== state.leadingItemId;
    const elapsed = viewport.timestampMs - state.startedAtMs;
    if (state.phase === "settling") {
      if (type === "layout-settled") {
        const nearTop =
          viewport.scrollOffset <=
          Math.max(viewport.viewportSize * CONTINUATION_TOP_VIEWPORTS, CONTINUATION_MIN_TOP_PX);
        return continueLoading &&
          !boundary.loading &&
          advanced &&
          nearTop &&
          state.consecutiveLoads < THREAD_HISTORY_MAX_CONSECUTIVE_AUTO_LOADS
          ? request(state.consecutiveLoads + 1)
          : idle;
      }
      if (elapsed < THREAD_HISTORY_SETTLE_TIMEOUT_MS) return { state: next, effect: null };
    } else {
      if (boundary.loading) return { state: { ...next, phase: "loading" }, effect: null };
      if (advanced) {
        return {
          state: { ...next, phase: "settling", startedAtMs: viewport.timestampMs },
          effect: null,
        };
      }
      if (state.phase === "loading") return idle;
      if (elapsed < THREAD_HISTORY_LOAD_START_TIMEOUT_MS) return { state: next, effect: null };
    }
    if (type === "sync") return idle;
  }

  if (viewport.suppressed || boundary.loading) return idle;
  if (type === "sync") {
    if (lastScroll === null) {
      return { state: { phase: "idle", lastScroll: makeStillSample(viewport) }, effect: null };
    }
    if (lastScroll.contentSize !== viewport.contentSize) {
      return { state: INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, effect: null };
    }
    return idle;
  }
  if (type !== "intent-up" && movement?.direction !== "up") return idle;
  const distance = resolveThreadHistoryPrefetchDistance(
    viewport.viewportSize,
    -(movement?.sample.velocityPxPerSec ?? 0),
    Math.max(0, viewport.contentSize - viewport.viewportSize),
  );
  return viewport.scrollOffset <= distance ? request(1) : idle;
}
