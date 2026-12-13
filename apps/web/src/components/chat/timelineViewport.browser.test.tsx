import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { attachTimelineViewport, type TimelineNavigation } from "./timelineViewport";

describe("attachTimelineViewport", () => {
  it("reports a scrollbar press but not a click on the scroller's empty padding", async () => {
    await using screen = await render(
      <div
        data-testid="timeline"
        style={{ height: 300, width: 400, overflowY: "auto", padding: "0 42px" }}
      >
        <div style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("timeline"), { position: { x: 10, y: 150 } });
    await userEvent.click(screen.getByTestId("timeline"), {
      position: { x: timeline.offsetWidth - 2, y: 150 },
    });

    expect(navigations).toEqual([
      { source: "pointer", onScrollbar: false },
      { source: "pointer", onScrollbar: true },
    ]);
    viewport.dispose();
  });

  it("[control:sync-fix-50449] reports Shift+Space as upward key navigation without firing on space-activated controls", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div style={{ height: 900 }} />
        <a href="#example">Example</a>
        <button type="button">Action</button>
      </div>,
    );

    const timeline = requirePresent(
      screen.container.querySelector<HTMLElement>('[data-testid="timeline"]'),
    );
    const link = requirePresent(timeline.querySelector("a"));
    const button = requirePresent(timeline.querySelector("button"));
    const viewport = attachTimelineViewport(timeline);
    const navigations: TimelineNavigation[] = [];
    viewport.subscribe((navigation) => {
      if (navigation.source === "key") navigations.push(navigation);
    });

    using _cleanup = { [Symbol.dispose]: viewport.dispose };
    timeline.scrollTop = timeline.scrollHeight;
    link.focus();
    await userEvent.keyboard("{Shift>} {/Shift}");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    await userEvent.keyboard("{Control>}{Shift>} {/Shift}{/Control}");

    button.focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>} {/Shift}");

    expect(navigations).toEqual([
      { source: "key", key: " ", direction: "up" },
      { source: "key", key: " ", direction: "down" },
    ]);
  });
  it("[control:sync-fix-51103] reports an upward selection drag only until the mouse is released", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 200, overflowY: "auto" }}>
        <p style={{ height: 1200 }}>Select this text</p>
      </div>,
    );
    const timeline = requirePresent(
      screen.container.querySelector<HTMLElement>('[data-testid="timeline"]'),
    );
    const paragraph = requirePresent(timeline.querySelector("p"));
    timeline.scrollTop = timeline.scrollHeight;
    const viewport = attachTimelineViewport(timeline);
    using _cleanup = { [Symbol.dispose]: viewport.dispose };
    const events: TimelineNavigation[] = [];
    viewport.subscribe((event) => events.push(event));
    const selection = requirePresent(timeline.ownerDocument.getSelection());
    using _clear = { [Symbol.dispose]: () => selection.removeAllRanges() };
    paragraph.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }),
    );
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    selection.removeAllRanges();
    selection.addRange(range);
    timeline.scrollTop -= 400;
    timeline.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new PointerEvent("pointerup", { pointerType: "mouse" }));
    timeline.scrollTop -= 300;
    timeline.dispatchEvent(new Event("scroll"));
    expect(events).toEqual([{ source: "pointer", onScrollbar: false }, { source: "scroll" }]);
  });
});
