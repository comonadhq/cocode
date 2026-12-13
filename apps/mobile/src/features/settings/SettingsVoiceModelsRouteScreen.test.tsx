import { EnvironmentId } from "@cocode/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const models = [
  { id: "one", name: "Base", description: "", languages: ["de"] },
  { id: "two", name: "Large", description: "", languages: ["it"] },
];
const retry = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, View: "div", Text: "span" }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "models" ? list() : AsyncResult.initial()),
  useAtomRefresh: (atom: string) => (atom === "models" ? retry : vi.fn()),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@cocode/client-runtime/voice-input", () => ({}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: "div" }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "host", label: "Office" }] }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../i18n/formattingLocale", () => ({ useFormattingLocale: () => "fr" }));
vi.mock("../voice-input/voiceDestination", () => ({
  voiceConnectionAtom: () => "connection",
  voiceSpeechStatusAtom: () => "status",
  voiceSpeechModelsAtom: () => "models",
  voiceSpeechBenchmarksAtom: () => "benchmarks",
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => "loading",
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: "span" }));
vi.mock("../../components/ui/AppSymbol", () => ({}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/ListActionRow", () => ({}));
vi.mock("../../components/ui/ListChoiceRow", () => ({}));
vi.mock("../../components/ui/ListRowLayout", () => ({}));
vi.mock("../../components/ui/ListRow", () => ({}));
vi.mock("../../components/ui/Progress", () => ({}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title, onAction }: { title: string; onAction?: () => void }) => (
    <button onClick={onAction}>{title}</button>
  ),
}));
vi.mock("../pull-requests/PullRequestSearchSheet", () => ({
  PullRequestSearchSheet: ({
    children,
    onQueryChange,
  }: {
    children: (props: { paddingBottom: number }) => ReactNode;
    onQueryChange: (query: string) => void;
  }) => (
    <>
      {["de", "  ALLEMAND ", "inconnu"].map((query) => (
        <button key={query} onClick={() => onQueryChange(query)} />
      ))}
      <output>{children({ paddingBottom: 0 })}</output>
    </>
  ),
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({
    data,
    ListEmptyComponent,
  }: {
    data: typeof models;
    ListEmptyComponent: ReactNode;
  }) => (data.length ? data.map((model) => model.id).join(",") : ListEmptyComponent),
}));

import { SettingsVoiceModelsRouteScreen } from "./SettingsVoiceModelsRouteScreen";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(() =>
      root.render(
        <SettingsVoiceModelsRouteScreen
          route={{ params: { environmentId: EnvironmentId.make("host") } }}
        />,
      ),
    );
  return {
    render,
    output: () => container.querySelector("output")?.textContent,
    click: (selector: string) =>
      act(() => container.querySelector<HTMLButtonElement>(selector)?.click()),
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("[control:sync-fix-50687] finds transcription models by code and displayed language name", () => {
  list.mockReturnValue(AsyncResult.success({ models }));
  using screen = setup();
  screen.render();
  expect(screen.output()).toBe("one,two");
  screen.click("button:nth-child(1)");
  expect(screen.output()).toBe("one");
  screen.click("button:nth-child(2)");
  expect(screen.output()).toBe("one");
  screen.click("button:nth-child(3)");
  expect(screen.output()).toBe("No models match");
});

it("[control:sync-fix-50694] retries a failed model query and shows progress until the list returns", () => {
  const error = AsyncResult.failure(Cause.fail("offline"));
  list.mockReturnValue(error);
  using screen = setup();
  screen.render();
  expect(screen.output()).toBe("Couldn’t load transcription models");
  screen.click("output button");
  expect(retry).toHaveBeenCalledTimes(1);
  list.mockReturnValue(AsyncResult.waiting(error));
  screen.render();
  expect(screen.output()).toBe("loading");
  list.mockReturnValue(AsyncResult.success({ models }));
  screen.render();
  expect(screen.output()).toBe("one,two");
  list.mockReturnValue(AsyncResult.success({ models: [] }));
  screen.render();
  expect(screen.output()).toBe("No transcription models");
});
