import { EnvironmentId, ThreadId } from "@cocode/contracts";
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
  const right = range.getBoundingClientRect().right;
  expect(right).toBeGreaterThan(window.innerWidth);
  await vi.waitFor(() => {
    const action = body.querySelector<HTMLElement>("[data-assistant-cite-action]");
    expect(action).not.toBeNull();
    expect(Number.parseFloat(action?.style.left ?? "")).toBeCloseTo(right, 0);
  });
});
