import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ProviderSubagentBar } from "./ProviderSubagentBar";
import { useVisibleSecondClock } from "./use-visible-second-clock";

vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: vi.fn() }));
vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({ Button: "button" }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("./NativeChildWorkSheet", () => ({ NativeChildWorkSheet: () => null }));

it("[control:sync-panel-voice] updates elapsed time without changing the read-only VoiceOver announcement until completion", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const renderAt = (now: number, completedAt: string | null = null) => {
    vi.mocked(useVisibleSecondClock).mockReturnValue(now);
    act(() =>
      root.render(
        <ProviderSubagentBar
          provider={null}
          modelLabel="Codex"
          effortLabel="High"
          status={{
            status: completedAt === null ? "running" : "completed",
            startedAt: new Date(0).toISOString(),
            completedAt,
          }}
          onOpenParent={null}
          inspect={null}
        />,
      ),
    );
    return container.querySelector("[aria-label]")?.getAttribute("aria-label");
  };
  const first = renderAt(2000);
  expect(container.textContent).toContain("Working 2s");
  const second = renderAt(3000);
  expect(container.textContent).toContain("Working 3s");
  expect(second).toBe(first);
  expect(first).toBe("Codex, High subagent, Working. It runs on its own and cannot take messages.");
  expect(renderAt(4000, new Date(4000).toISOString())).toBe(
    "Codex, High subagent, Completed in 4s. It runs on its own and cannot take messages.",
  );
});
