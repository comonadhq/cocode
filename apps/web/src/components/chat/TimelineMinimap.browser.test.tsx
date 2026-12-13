import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TimelineMinimap } from "./TimelineMinimap";

it.each(["Escape", "pointer exit"])(
  "[control:sync-fix-52717] navigates from the current turn after %s",
  async (dismiss) => {
    const items = ["one", "two", "three", "four"].map((userText, rowIndex) => ({
      id: userText,
      userText,
      rowIndex,
      assistantText: null,
    }));
    const onSelect = vi.fn();
    await using screen = await render(
      <TimelineMinimap
        hasPersistentGutter
        hitStrip={{ left: 0, width: 32 }}
        currentIndex={2}
        atEnd={false}
        items={items}
        stripMap={new Map()}
        onWheel={() => {}}
        onSelect={onSelect}
      />,
    );
    const rail = screen.getByRole("button", { name: /^Jump to message/ });
    await act(() => rail.element().focus());
    await expect.element(rail).toHaveAccessibleName("Jump to message: three");
    if (dismiss === "Escape") {
      await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
      await expect.element(rail).toHaveAccessibleName("Jump to message: three");
      await userEvent.keyboard("{Escape}");
    } else
      await act(() => {
        rail
          .element()
          .dispatchEvent(
            new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
          );
      });
    await expect.element(rail).toHaveAccessibleName("Jump to message: User message");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onSelect.mock.calls).toEqual([[items[3]]]);
  },
);
