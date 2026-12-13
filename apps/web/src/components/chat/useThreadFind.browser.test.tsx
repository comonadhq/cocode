import { EnvironmentId, ThreadId, type OrchestrationV2SearchThreadInput } from "@cocode/contracts";
import { scopedThreadKey } from "@cocode/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { createThreadWindow } from "../../../test/threadWindow";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { useThreadFind } from "./useThreadFind";
import { threadFindStoreOf } from "./threadFindStore";

const theme = vi.hoisted(() => vi.fn<() => "light" | "dark">());
vi.mock("~/hooks/useTheme", () => ({ useRenderedAppearance: theme }));
vi.mock("~/state/entities", () => ({ useThreadProjection: () => null }));
vi.mock("~/state/queries", () => ({ useDebouncedValue: (value: string) => value }));
vi.mock("~/state/orchestration", () => ({
  orchestrationEnvironment: {
    threadFind: ({ input }: { input: OrchestrationV2SearchThreadInput }) => input,
  },
}));
vi.mock("~/state/query", () => {
  const results = [0, 1].map((occurrence) => ({
    totalMatches: 2,
    activeIndex: occurrence,
    complete: true,
    navigation: [{ entryId: "answer", runId: null, startIndex: 0, count: 2 }],
    match: { entryId: "answer", runId: null, occurrence },
  }));
  return {
    useEnvironmentQuery: (input: OrchestrationV2SearchThreadInput | null) => ({
      isPending: false,
      error: null,
      data: input ? results[(input.start?.occurrence ?? 0) + (input.offset ?? 0)] : null,
    }),
  };
});

const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };
function Find() {
  const { barProps, timelineProps } = useThreadFind({ thread, enabled: true });
  return (
    <button onClick={barProps.onNext}>Match {timelineProps.activeFindMatch?.occurrence}</button>
  );
}

function setup() {
  theme.mockReturnValue("light");
}

it("[control:sync-fix-52522] retains the selected occurrence after a theme change in its own window", async () => {
  setup();
  using stack = new DisposableStack();
  const { view } = createThreadWindow(stack);
  threadFindStoreOf(view).setState({ threadKey: scopedThreadKey(thread), query: "needle" });
  const element = () => (
    <OwnerWindowContext value={view}>
      <Find />
    </OwnerWindowContext>
  );
  await using screen = await render(element());
  await userEvent.click(screen.getByRole("button", { name: "Match 0" }));
  await expect.element(screen.getByText("Match 1")).toBeVisible();
  theme.mockReturnValue("dark");
  await screen.rerender(element());
  expect(screen.container.textContent).toBe("Match 1");
});
