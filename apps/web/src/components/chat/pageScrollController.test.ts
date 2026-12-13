import { describe, expect, test } from "vite-plus/test";

import { createPageScrollController, getTimelinePageScrollKey } from "./pageScrollController";

describe("page scroll helpers", () => {
  const composerPageScrollEvent = (
    overrides: Partial<Parameters<typeof getTimelinePageScrollKey>[0]> = {},
  ) => ({
    altKey: false,
    clientHeight: 200,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    key: "PageDown",
    keyCode: 34,
    metaKey: false,
    scrollHeight: 200,
    scrollTop: 0,
    shiftKey: false,
    ...overrides,
  });

  test("leaves page keys to an overflowing composer until it reaches the boundary", () => {
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 0 })),
    ).toBeNull();
    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 400,
        }),
      ),
    ).toBeNull();

    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 0,
        }),
      ),
    ).toBe("PageUp");
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 400 })),
    ).toBe("PageDown");
  });

  test("[control:sync-fix-51869] a frame before the hold start never reverses PageDown", () => {
    const container = {
      clientHeight: 186,
      scrollHeight: 1200,
      scrollTop: 200,
      getBoundingClientRect: () => ({ height: 186 }),
    };
    let startHold: () => void = () => {};
    let frame: FrameRequestCallback = () => {};
    const controller = createPageScrollController({
      getContainer: () => container,
      getScrollPaddingBottomPx: () => 0,
      env: {
        now: () => 100,
        prefersReducedMotion: () => true,
        setTimeout: (callback) => {
          startHold = callback;
          return 1;
        },
        requestAnimationFrame: (callback) => {
          frame = callback;
          return 1;
        },
        clearTimeout: () => {},
        cancelAnimationFrame: () => {},
      },
    });

    controller.handleKeyDown("PageDown");
    const afterPage = container.scrollTop;
    startHold();
    frame(95);
    expect(container.scrollTop).toBe(afterPage);
    frame(110);
    expect(container.scrollTop).toBeGreaterThan(afterPage);
    controller.handleKeyUp("PageDown");
    const released = container.scrollTop;
    frame(130);
    expect(container.scrollTop).toBe(released);
  });
});
