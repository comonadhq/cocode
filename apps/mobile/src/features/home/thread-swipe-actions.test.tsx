import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { withThreadDismissal } from "./thread-dismissal";

const timing = vi.hoisted(() => ({
  finishes: new Array<(finished: boolean) => void>(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: (props: {
    readonly children?: ReactNode;
    readonly style?: { readonly height?: number };
    readonly accessibilityElementsHidden?: boolean;
  }) => (
    <div
      style={props.style?.height === 0 ? { height: 0 } : undefined}
      aria-hidden={props.accessibilityElementsHidden}
    >
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  return {
    default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
    cancelAnimation: () => {},
    Easing: { out: () => undefined, cubic: () => undefined },
    ReduceMotion: { System: "system" },
    runOnJS: (callback: unknown) => callback,
    runOnUI: (callback: unknown) => callback,
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: number | boolean) =>
      useRef({
        value: initial,
        set(value: number | boolean) {
          this.value = value;
        },
      }).current,
    withTiming: (value: number, _options: object, finished?: (finished: boolean) => void) => {
      if (finished !== undefined) timing.finishes.push(finished);
      return value;
    },
  };
});
vi.mock("expo-haptics", () => ({ impactAsync: async () => {} }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ lineHeight: 10 }),
}));

import { ThreadSwipeable } from "./thread-swipe-actions";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  timing.finishes.length = 0;
  const container = document.createElement("div");
  const root = createRoot(container);

  return {
    render(threadKey: string, listAnimatesLayout: boolean) {
      act(() =>
        root.render(
          <ThreadSwipeable
            listAnimatesLayout={listAnimatesLayout}
            backgroundColor="white"
            threadKey={threadKey}
            threadTitle={threadKey}
            fullSwipeWidth={320}
            onDelete={() => {}}
            primaryAction={{
              label: "Settle",
              accessibilityLabel: "Settle thread",
              icon: "checkmark",
              onPress: () => {},
            }}
          >
            {() => <button type="button">{threadKey}</button>}
          </ThreadSwipeable>,
        ),
      );
    },
    async finishAnimation() {
      const completed = timing.finishes.shift();
      if (completed === undefined) throw new Error("No dismissal animation is pending");
      await act(async () => completed(true));
    },
    collapsedHeight() {
      return container.querySelector<HTMLElement>('[aria-hidden="true"]')?.style.height ?? null;
    },
    rowButton() {
      const button = container.querySelector("button");
      if (button === null) throw new Error("The thread row is missing");
      return button;
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

function beginDismissal(threadKey: string, command: () => Promise<boolean>) {
  const result = Promise.withResolvers<boolean>();
  act(() => {
    void withThreadDismissal(threadKey, command, Boolean).then(result.resolve, result.reject);
  });
  return result.promise;
}

it("restores a failed settlement and lets a retry close the same gap", async () => {
  using screen = setup();
  const key = "environment:thread";
  screen.render(key, true);
  const button = screen.rowButton();
  const reply = Promise.withResolvers<boolean>();
  const command = vi.fn(() => reply.promise);
  const finished = beginDismissal(key, command);
  expect(command).toHaveBeenCalledTimes(0);

  await screen.finishAnimation();

  expect(screen.collapsedHeight()).toBe("0px");
  expect(command).toHaveBeenCalledTimes(1);
  await act(async () => {
    reply.resolve(false);
    expect(await finished).toBe(false);
  });
  expect(screen.collapsedHeight()).toBeNull();
  expect(screen.rowButton()).toBe(button);

  const retry = beginDismissal(key, async () => true);
  await screen.finishAnimation();
  expect(await retry).toBe(true);
  expect(screen.collapsedHeight()).toBe("0px");
});

it("keeps the row's own height animation when its container has no list transition", async () => {
  using screen = setup();
  const key = "environment:archived";
  screen.render(key, false);
  const command = vi.fn(async () => true);
  const finished = beginDismissal(key, command);

  await screen.finishAnimation();
  expect(command).toHaveBeenCalledTimes(0);
  expect(screen.collapsedHeight()).toBeNull();
  await screen.finishAnimation();

  expect(await finished).toBe(true);
  expect(command).toHaveBeenCalledTimes(1);
  expect(screen.collapsedHeight()).toBeNull();
});

it("ignores the previous slide completion when an animated-list row is recycled", async () => {
  using screen = setup();
  const previous = "first-env:thread";
  const current = "second-env:thread";
  screen.render(previous, true);
  const finished = beginDismissal(previous, async () => true);

  screen.render(current, true);
  expect(await finished).toBe(true);
  await screen.finishAnimation();

  expect(screen.rowButton().textContent).toBe(current);
  expect(screen.collapsedHeight()).toBeNull();
  expect(timing.finishes).toHaveLength(0);
});
