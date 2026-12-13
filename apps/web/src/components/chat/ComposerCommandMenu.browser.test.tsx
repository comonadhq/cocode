import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComposerCommandMenu } from "./ComposerCommandMenu";
const description = "Select a different model for the current conversation";
function menu(width: number, listId: string) {
  return (
    <div style={{ width }}>
      <ComposerCommandMenu
        listId={listId}
        items={[
          { id: "model", type: "slash-command", command: "model", label: "/model", description },
        ]}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="slash-command"
        activeItemId="model"
        onHighlightedItemChange={vi.fn()}
        onSelect={vi.fn()}
      />
    </div>
  );
}
function focusInput(listId: string) {
  const input = document.createElement("input");
  input.setAttribute("aria-controls", listId);
  document.body.append(input);
  input.focus();
  return { input, [Symbol.dispose]: () => input.remove() };
}
it("[control:sync-fix-52824] shows the highlighted command description only while resize clips it", async () => {
  using _editor = focusInput("commands");
  await using screen = await render(menu(740, "commands"));
  const tip = () => document.querySelector('[data-slot="tooltip-popup"][data-open]');
  expect(tip()).toBeNull();
  await screen.rerender(menu(190, "commands"));
  await vi.waitFor(() => expect(tip()?.textContent).toBe(description));
  await screen.rerender(menu(740, "commands"));
  await vi.waitFor(() => expect(tip()).toBeNull());
});
