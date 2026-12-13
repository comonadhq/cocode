import { EnvironmentId, RuntimeRequestId, ThreadId } from "@cocode/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingUserInput } from "../../lib/threadActivity";

const harness = vi.hoisted(() => ({
  navigate: [] as Array<[string, object | undefined]>,
  openedUrls: [] as string[],
}));

type Children = { children?: ReactNode };
type AccessibleView = Children & { accessibilityElementsHidden?: boolean };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, accessibilityElementsHidden }: AccessibleView) => (
    <div hidden={accessibilityElementsHidden}>{children}</div>
  ),
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children, onPress }: Children & { onPress?: () => void }) => (
    <div onClick={onPress}>{children}</div>
  ),
}));
vi.mock("react-native-reanimated", () => {
  const animation = { duration: () => ({ easing: () => ({}) }) };
  return {
    default: {
      View: ({ children, accessibilityElementsHidden }: AccessibleView) => (
        <div hidden={accessibilityElementsHidden}>{children}</div>
      ),
    },
    Easing: { out: () => () => 0, cubic: () => 0 },
    FadeInUp: animation,
    FadeOutDown: animation,
    useAnimatedStyle: () => ({}),
    useSharedValue: (value: number) => ({ value, set: () => {} }),
  };
});
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: (props: {
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("./QuestionAttachments", () => ({ QuestionAttachments: () => null }));
vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string; onLinkPress?: (href: string) => void }) => (
    <p>
      {[...props.markdown.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, label, href]) => (
        <button key={href} type="button" onClick={() => props.onLinkPress?.(href!)}>
          {label}
        </button>
      ))}
    </p>
  ),
}));
vi.mock("../../state/entities", () => ({
  useLiveThreadLinkLabels: (markdown: string) => markdown,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useOpenPullRequest: () => async (url: string) => {
    harness.openedUrls.push(url);
    return true;
  },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: (name: string, params?: object) => harness.navigate.push([name, params]),
  }),
}));

import { PendingUserInputCard, type PendingUserInputCardProps } from "./PendingUserInputCard";

function setup(
  questionMarkdown: string,
  cardProps: Partial<
    Pick<
      PendingUserInputCardProps,
      "collapsed" | "canOperateThread" | "onStopThread" | "onToggleCollapsed"
    >
  > = {},
  multiSelect = false,
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.navigate = [];
  harness.openedUrls = [];

  const pendingUserInput: PendingUserInput = {
    requestId: RuntimeRequestId.make("request-1"),
    createdAt: "2026-11-17T10:00:00.000Z",
    responseCapability: "live",
    dismissible: true,
    questions: [
      {
        id: "question-1",
        header: "Review",
        question: questionMarkdown,
        options: multiSelect
          ? [
              { label: "Web", description: "Browser" },
              { label: "Desktop", description: "Application" },
            ]
          : [],
        allowCustomAnswer: false,
        multiSelect,
      },
    ],
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <PendingUserInputCard
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        workspaceRoot="/repo"
        canOperateThread
        pendingUserInput={pendingUserInput}
        maxHeight={{ value: 600 } as never}
        cardProgress={{ value: 1, set: () => {} } as never}
        cardCoverage={{ value: 0, set: () => {} } as never}
        collapsed={false}
        onToggleCollapsed={() => {}}
        drafts={{}}
        answers={null}
        respondingUserInputId={null}
        onSelectOption={() => {}}
        onChangeCustomAnswer={() => {}}
        onSubmit={async () => {}}
        onDismiss={async () => {}}
        {...cardProps}
      />,
    ),
  );
  return {
    labels() {
      return [...container.querySelectorAll("span")]
        .filter((label) => label.closest("[hidden]") === null)
        .map((label) => label.textContent);
    },
    stopButtons() {
      return [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Stop"]')].filter(
        (button) => button.closest("[hidden]") === null,
      );
    },
    async pressLink(label: string) {
      const link = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      );
      if (!link) throw new Error(`No link labelled ${label}`);
      await act(async () => link.click());
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it("[control:sync-fix-54174] announces multiple selection without repeating the question as a heading", () => {
  using multiple = setup(" Review ", {}, true);
  expect(multiple.labels()).toContain("Select all that apply");
  expect(multiple.labels()).not.toContain("Review");
  using single = setup("Which file?");
  expect(single.labels()).toContain("Review");
  expect(single.labels()).not.toContain("Select all that apply");
});

it.each([
  { state: "collapsed", collapsed: true },
  { state: "expanded", collapsed: false },
])("[control:compat-stop] routes Stop in the $state question card", async ({ collapsed }) => {
  const onStopThread = vi.fn();
  const onToggleCollapsed = vi.fn();
  using screen = setup("Which files should I keep?", {
    collapsed,
    onStopThread,
    onToggleCollapsed,
  });

  const buttons = screen.stopButtons();
  expect(buttons.map((button) => button.disabled)).toEqual([false]);
  const [stop] = buttons;
  if (stop === undefined) throw new Error("The card has no visible Stop button");
  await act(async () => stop.click());

  expect(onStopThread).toHaveBeenCalledTimes(1);
  expect(onToggleCollapsed).toHaveBeenCalledTimes(0);
});

it("keeps Stop disabled in the expanded card without operate access", async () => {
  const onStopThread = vi.fn();
  using screen = setup("Which files should I keep?", { canOperateThread: false, onStopThread });

  const buttons = screen.stopButtons();
  expect(buttons.map((button) => button.disabled)).toEqual([true]);
  const [stop] = buttons;
  if (stop === undefined) throw new Error("The card has no visible Stop button");
  await act(async () => stop.click());

  expect(onStopThread).toHaveBeenCalledTimes(0);
});
