import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useSideChat } from "./useSideChat";

const actions = vi.hoisted(() => ({ fork: vi.fn(), turn: vi.fn(), show: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => actions.fork }));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => actions.turn,
}));
vi.mock("../../state/entities", () => ({
  waitForThreadShell: async () => true,
  readThreadShell: () => ({ runtimeMode: "full-access" }),
}));
vi.mock("../../rightPanelStore", () => ({
  useRightPanelStore: { getState: () => ({ openThread: actions.show }) },
}));
const parent = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("parent"));
function setup() {
  vi.clearAllMocks();
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(parent, "parent text");
  return drafts;
}
function SideChat({ report }: { report?: (result: unknown) => void }) {
  const chat = useSideChat({
    threadRef: parent,
    readSettings: () => ({ runtimeMode: "full-access", modelSelection: undefined }),
    onError: (message) => {
      throw new Error(message);
    },
  });
  return (
    <button
      type="button"
      onClick={() => {
        const accepted = chat.openDraft("quoted text");
        report?.(accepted);
      }}
    >
      Ask
    </button>
  );
}
it("[control:sync-fix-50871-draft] leaves the quote unsent in a separate draft and keeps the parent text", async () => {
  const drafts = setup();
  actions.fork.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SideChat />);
  await screen.getByRole("button", { name: "Ask" }).click();
  await vi.waitFor(() => expect(actions.show).toHaveBeenCalledTimes(1));
  const target: unknown = actions.show.mock.calls[0]?.[1];
  if (typeof target !== "string") throw new Error("The side chat did not open");
  const child = scopeThreadRef(parent.environmentId, ThreadId.make(target));
  expect(drafts.getComposerDraft(child)?.prompt).toBe("quoted text");
  expect(drafts.getComposerDraft(parent)?.prompt).toBe("parent text");
  expect(actions.turn).not.toHaveBeenCalled();
  drafts.clearComposerContent(child);
  drafts.clearComposerContent(parent);
});

it("[control:sync-fix-50946-pending] refuses a second draft immediately while the first fork is pending", async () => {
  const drafts = setup();
  const fork = Promise.withResolvers<{ _tag: "Success" }>();
  actions.fork.mockReturnValue(fork.promise);
  const report = vi.fn();
  await using screen = await render(<SideChat report={report} />);
  const button = screen.getByRole("button", { name: "Ask" });
  await button.click();
  await button.click();
  fork.resolve({ _tag: "Success" });
  await vi.waitFor(() => expect(actions.show).toHaveBeenCalledTimes(1));
  expect(actions.fork).toHaveBeenCalledTimes(1);
  const target: unknown = actions.show.mock.calls[0]?.[1];
  if (typeof target !== "string") throw new Error("Missing child");
  drafts.clearComposerContent(scopeThreadRef(parent.environmentId, ThreadId.make(target)));
  drafts.clearComposerContent(parent);
  expect(report.mock.calls).toEqual([[true], [false]]);
});
