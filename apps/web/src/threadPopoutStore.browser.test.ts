import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import {
  focusTerminal,
  getTerminalFocusOwner,
  registerTerminalFocusTarget,
} from "./lib/terminalFocus";
import {
  closeAllThreadPopouts,
  closeThreadPopout,
  openThreadPopout,
  threadPopoutWindow,
  useThreadPopoutStore,
} from "./threadPopoutStore";

vi.mock("./components/ChatView", () => ({ default: () => null }));
vi.mock("./pierre-icons", () => ({ ensurePierreIconSprite: () => {} }));

const local = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("same"));
const remote = scopeThreadRef(EnvironmentId.make("remote"), local.threadId);

function childWindow(stack: DisposableStack) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  stack.defer(() => frame.remove());
  const child = frame.contentWindow;
  if (!child) throw new Error("Missing child window");
  const close = stack.use(vi.spyOn(child, "close").mockImplementation(() => {}));
  return { child, close };
}

it("[control:sync-popout] keeps a replacement and the other host open when the old window finishes closing", async () => {
  using stack = new DisposableStack();
  const first = childWindow(stack);
  const second = childWindow(stack);
  const replacement = childWindow(stack);
  using open = vi
    .spyOn(window, "open")
    .mockReturnValueOnce(first.child)
    .mockReturnValueOnce(second.child)
    .mockReturnValueOnce(replacement.child);
  stack.defer(closeAllThreadPopouts);
  await Promise.all([openThreadPopout(local), openThreadPopout(remote), openThreadPopout(local)]);
  expect(open).toHaveBeenCalledTimes(2);
  expect(threadPopoutWindow(local)).toBe(first.child);
  expect(threadPopoutWindow(remote)).toBe(second.child);
  closeThreadPopout(local);
  await openThreadPopout(local);
  first.child.dispatchEvent(new Event("pagehide"));
  expect(threadPopoutWindow(local) === replacement.child).toBe(true);
  expect(threadPopoutWindow(remote) === second.child).toBe(true);
  second.child.dispatchEvent(new Event("focus"));
  expect(useThreadPopoutStore.getState().workingKey).toBe("remote:same");
  first.child.dispatchEvent(new Event("focus"));
  expect(useThreadPopoutStore.getState().workingKey).toBe("remote:same");
  second.child.dispatchEvent(new Event("pagehide"));
  expect(threadPopoutWindow(remote)).toBeUndefined();
  expect(threadPopoutWindow(local) === replacement.child).toBe(true);
  closeAllThreadPopouts();
  expect(useThreadPopoutStore.getState()).toEqual({ popouts: [], citations: {}, workingKey: null });
  expect([first, second, replacement].map(({ close }) => close.mock.calls.length)).toEqual([
    1, 1, 1,
  ]);
});

it("can reopen immediately after the host cancels an in-flight open", async () => {
  using stack = new DisposableStack();
  const replacement = childWindow(stack);
  using open = vi.spyOn(window, "open").mockReturnValue(replacement.child);
  stack.defer(closeAllThreadPopouts);
  const cancelled = openThreadPopout(local);
  closeAllThreadPopouts();
  await Promise.all([cancelled, openThreadPopout(local)]);
  expect(open).toHaveBeenCalledOnce();
  expect(threadPopoutWindow(local) === replacement.child).toBe(true);
});

it("keeps each window's terminal focus request until its own viewport mounts", async () => {
  using stack = new DisposableStack();
  const { child } = childWindow(stack);
  const input = child.document.createElement("textarea");
  input.dataset.terminalOwner = "drawer";
  child.document.body.append(input);
  using _open = vi.spyOn(window, "open").mockReturnValue(child);
  stack.defer(closeAllThreadPopouts);
  await openThreadPopout(remote);
  focusTerminal(remote, "shell");
  focusTerminal(local, "shell");
  const focused: string[] = [];
  for (const ref of [local, remote]) {
    stack.defer(
      registerTerminalFocusTarget({
        threadRef: ref,
        terminalId: "shell",
        focus: () => {
          focused.push(ref.environmentId);
          if (ref === remote) input.focus();
          return true;
        },
      }),
    );
  }
  expect(focused).toEqual(["local", "remote"]);
  expect(getTerminalFocusOwner(child.document)).toBe("drawer");
  expect(getTerminalFocusOwner(document)).toBeNull();
});
