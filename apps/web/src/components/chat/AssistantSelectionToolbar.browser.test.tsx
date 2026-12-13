import "~/index.css";
import { type AssistantCitation, EnvironmentId, ThreadId } from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect, it, vi } from "vite-plus/test";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { createThreadWindow } from "../../../test/threadWindow";
import { render } from "../../../test/render";
import { PortalContainerContext } from "../ui/portal-container";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";

it("[control:sync-cite-51939-465beb] places Cite beside the selection in a wider thread window", async () => {
  using stack = new DisposableStack();
  const { frame, view } = createThreadWindow(stack);
  const resized = Promise.withResolvers<void>();
  view.addEventListener("resize", () => resized.resolve(), { once: true });
  frame.width = String(window.innerWidth + 600);
  await resized.promise;
  const body = view.document.body;
  const answer = view.document.createElement("span");
  answer.dataset.assistantCitationSource = "response";
  answer.style.marginLeft = `${window.innerWidth + 100}px`;
  answer.textContent = "Selected answer";
  body.append(answer);
  await using _screen = await render(
    <OwnerWindowContext value={view}>
      <PortalContainerContext value={body}>
        <AssistantSelectionToolbar
          viewport={body}
          threadRef={{
            environmentId: EnvironmentId.make("local"),
            threadId: ThreadId.make("thread"),
          }}
          onCite={() => true}
        />
      </PortalContainerContext>
    </OwnerWindowContext>,
  );
  const range = view.document.createRange();
  range.selectNodeContents(answer);
  view.getSelection()?.addRange(range);
  const left = range.getBoundingClientRect().left;
  expect(left).toBeGreaterThan(window.innerWidth);
  await vi.waitFor(() => {
    const action = body.querySelector<HTMLElement>("[data-assistant-cite-action]");
    expect(action).not.toBeNull();
    expect(
      Number.parseFloat(action?.closest<HTMLElement>('[role="group"]')?.style.left ?? ""),
    ).toBeCloseTo(left, 0);
  });
});

async function selectAnswer(ask: (citation: AssistantCitation) => boolean) {
  await using stack = new AsyncDisposableStack();
  const viewport = document.createElement("div");
  viewport.style.cssText = "height: 300px; width: 600px; padding: 70px 0 0 60px;";
  const answer = document.createElement("span");
  answer.dataset.assistantCitationSource = "answer";
  answer.textContent = "Part of this reply";
  viewport.append(answer);
  document.body.append(viewport);
  stack.defer(() => viewport.remove());
  const selection = requirePresent(document.getSelection());
  stack.defer(() => selection.removeAllRanges());
  stack.use(
    await render(
      <AssistantSelectionToolbar
        viewport={viewport}
        threadRef={{
          environmentId: EnvironmentId.make("local"),
          threadId: ThreadId.make("parent"),
        }}
        onCite={() => true}
        onAskInSideChat={ask}
      />,
    ),
  );
  const range = document.createRange();
  range.selectNodeContents(answer);
  selection.removeAllRanges();
  selection.addRange(range);
  const cite = await vi.waitFor(() =>
    requirePresent(document.querySelector<HTMLButtonElement>("[data-assistant-cite-action]")),
  );
  const button = requirePresent(
    Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Ask in side chat",
    ),
  );
  return Object.assign(stack.move(), { selection, cite, button, answer });
}
it("[control:sync-fix-50871] opens a side chat with the exact passage from the selected parent reply", async () => {
  const ask = vi.fn(() => true);
  await using toolbar = await selectAnswer(ask);
  expect(toolbar.cite.closest('[role="group"]')?.getBoundingClientRect().left).toBeCloseTo(
    toolbar.answer.getBoundingClientRect().left,
    0,
  );
  toolbar.button.click();
  expect(ask.mock.calls).toEqual([
    [
      expect.objectContaining({
        messageId: "answer",
        threadId: "parent",
        text: "Part of this reply",
      }),
    ],
  ]);
  expect(toolbar.selection.isCollapsed).toBe(true);
});

it("[control:sync-fix-50946] keeps the selected passage when another side chat is opening", async () => {
  const ask = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  await using toolbar = await selectAnswer(ask);
  toolbar.button.click();
  expect(toolbar.selection.toString()).toBe("Part of this reply");
  expect(toolbar.button.isConnected).toBe(true);
  toolbar.button.click();
  expect(toolbar.selection.isCollapsed).toBe(true);
  expect(ask.mock.calls[1]).toEqual(ask.mock.calls[0]);
});
