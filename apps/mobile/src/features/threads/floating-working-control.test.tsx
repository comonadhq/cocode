import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { FloatingWorkingControl } from "./floating-working-control";

vi.mock("expo-glass-effect", () => ({ GlassContainer: "div", GlassView: "div" }));
vi.mock("uniwind", () => ({ withUniwind: (view: unknown) => view }));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: false }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../browser/browser-preview-button", () => ({ BrowserPreviewButton: () => null }));
vi.mock("../devices/device-preview-button", () => ({ DevicePreviewButton: () => null }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
  useWindowDimensions: () => ({ width: 390 }),
}));
vi.mock("react-native-reanimated", () => {
  const animation = {
    duration: () => animation,
    delay: () => animation,
    reduceMotion: () => animation,
  };
  return {
    default: {
      View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      createAnimatedComponent: (view: unknown) => view,
    },
    Easing: { out: vi.fn() },
    FadeIn: animation,
    FadeOut: animation,
    ReduceMotion: { System: 0 },
    useReducedMotion: () => true,
    useAnimatedStyle: () => ({}),
    useSharedValue: () => ({ set: vi.fn() }),
    withTiming: vi.fn(),
  };
});
it("[control:sync-fix-49824] opens the objective from a goal without resume or clear actions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  function Goal() {
    const [open, setOpen] = useState(false);
    const objective = "Review\n  changes";
    const status = {
      kind: "goal",
      label: "Paused",
      usage: "200 tokens",
      objective,
      accessibilityLabel: "Paused",
      actions: [],
      onPress: () => setOpen(true),
    } satisfies NonNullable<Parameters<typeof FloatingWorkingControl>[0]["status"]>;
    return open ? (
      <pre>{objective}</pre>
    ) : (
      <FloatingWorkingControl
        colorScheme="light"
        status={status}
        devicePreview={null}
        browserPreview={null}
        showScrollToEnd={false}
        onScrollToEnd={vi.fn()}
        agents={null}
        onOpenAgents={vi.fn()}
        queuedCount={0}
        onOpenQueue={vi.fn()}
      />
    );
  }
  try {
    await act(async () => root.render(<Goal />));
    const button = requirePresent(container.querySelector("button"));
    expect(button.textContent).toBe("Paused · 200 tokens · Review changes");
    await act(async () => button.click());
    expect(container.textContent).toBe("Review\n  changes");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
