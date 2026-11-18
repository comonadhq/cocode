import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const keyboard = vi.hoisted(() => ({ visible: false }));

vi.mock("react-native", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  type Host = {
    readonly measureInWindow: (
      measure: (x: number, y: number, width: number, height: number) => void,
    ) => void;
  };
  const View = forwardRef<Host, { readonly children?: ReactNode }>((props, ref) => {
    useImperativeHandle(ref, () => ({ measureInWindow: (measure) => measure(40, 64, 24, 24) }), []);
    return createElement("div", {}, props.children);
  });
  return {
    View,
    ScrollView: View,
    Pressable: ({
      children,
      onPress,
    }: {
      readonly children?: ReactNode;
      readonly onPress?: () => void;
    }) => createElement("button", { type: "button", onClick: onPress }, children),
  };
});

vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: (select: (state: { isVisible: boolean; height: number }) => unknown) =>
    select({ isVisible: keyboard.visible, height: keyboard.visible ? 240 : 0 }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: () => null },
  FadeIn: { duration: () => undefined },
}));
vi.mock("../../lib/backHandler", () => ({ useHardwareBack: () => undefined }));
vi.mock("./OverlayPortal", () => ({
  OverlayPortal: ({ children }: { readonly children: ReactNode }) => (
    <div data-menu-overlay="">{children}</div>
  ),
}));
vi.mock("./useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1, menuWidth: 200, menuItemHeight: 44 }),
}));
vi.mock("./MenuPopup", () => ({ MenuPopup: () => null }));

import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";

it("[control:native-keyboard-menu] closes a keyboard-anchored menu on keyboard hide and can reopen without the keyboard", async () => {
  keyboard.visible = true;
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  await using _screen = { [Symbol.asyncDispose]: () => act(async () => root.unmount()) };
  const render = () =>
    act(async () =>
      root.render(
        <AndroidAnchoredMenu actions={[]}>
          {(open) => <button onClick={open}>Open menu</button>}
        </AndroidAnchoredMenu>,
      ),
    );
  const open = async () => {
    const trigger = host.querySelector("button");
    if (!trigger) throw new Error("Expected the menu trigger");
    await act(async () => trigger.click());
  };
  const overlay = () => host.querySelector("[data-menu-overlay]");

  await render();
  await open();
  expect(overlay()).not.toBeNull();
  keyboard.visible = false;
  await render();
  expect(overlay()).toBeNull();
  await open();
  expect(overlay()).not.toBeNull();
});
