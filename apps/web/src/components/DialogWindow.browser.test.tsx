import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { CustomSnoozeDialogHost, requestCustomSnooze } from "./CustomSnoozeDialog";
import { openThreadGroupDialog, ThreadGroupDialogHost } from "./ThreadGroupDialog";

it.each(["group", "snooze"])(
  "[control:sync-popout-51939-657d6b] keeps the %s dialog in its thread window until that window closes",
  async (kind) => {
    await using screen = await render(
      <>
        <iframe title="Thread" sandbox="allow-same-origin" />
        <CustomSnoozeDialogHost />
        <ThreadGroupDialogHost />
      </>,
    );
    const frame = screen.getByTitle("Thread").element();
    if (!(frame instanceof HTMLIFrameElement) || !frame.contentWindow)
      throw new Error("Missing thread window");
    const child = frame.contentWindow;
    const threadRef = scopeThreadRef(EnvironmentId.make("remote"), ThreadId.make("one"));
    const popout = {
      key: "remote:one",
      name: "Thread",
      window: child,
      threadRef,
      chat: child.document.createElement("div"),
      popups: child.document.body,
      ChatView: () => <div />,
      dispose: () => {},
    };
    using stack = new DisposableStack();
    stack.defer(() => useThreadPopoutStore.setState(useThreadPopoutStore.getInitialState()));
    useThreadPopoutStore.setState({ popouts: [popout], workingKey: popout.key });
    const snooze = kind === "snooze" ? requestCustomSnooze() : null;
    if (kind === "group") openThreadGroupDialog({ kind: "add", threads: [] });
    const dialog = () => child.document.querySelector('[role="dialog"]');
    await vi.waitFor(() =>
      expect(dialog()?.textContent ?? "").toContain(
        kind === "snooze" ? "Custom snooze" : "Add to group",
      ),
    );
    await act(() => {
      useThreadPopoutStore.setState({ workingKey: null });
    });
    expect(dialog()).not.toBeNull();
    await act(() => {
      useThreadPopoutStore.setState({ popouts: [] });
    });
    if (snooze) expect(await snooze).toBeNull();
    expect(dialog()).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);
