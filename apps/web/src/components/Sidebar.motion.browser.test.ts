import { describe, expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { createSidebarListMotion } from "./Sidebar.motion";

describe("sidebar list motion", () => {
  it("slides rows above a removal at the bottom instead of jumping with the scroll clamp", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 200px; overflow-y: auto; overflow-anchor: none";
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; margin: 0; padding: 0; list-style: none";
    const rows = Array.from({ length: 10 }, () => {
      const row = document.createElement("li");
      row.style.height = "64px";
      list.append(row);
      return row;
    });
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    motion.update(false);
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
    const above = rows[7]!;
    const before = above.getBoundingClientRect().top;

    rows[8]!.remove();
    motion.update(true);
    for (const animation of above.getAnimations()) animation.pause();

    expect(above.getBoundingClientRect().top).toBe(before);
  });

  it("drops release padding a short list's free space absorbs", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "display: flex; flex-direction: column; height: 300px; overflow: auto";
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; flex: 1; margin: 0";
    for (let index = 0; index < 3; index++) {
      const row = document.createElement("li");
      row.style.height = "40px";
      list.append(row);
    }
    const dragSpacer = document.createElement("li");
    dragSpacer.style.cssText = "position: absolute; inset-inline: 0; bottom: -120px; height: 1px";
    list.append(dragSpacer);
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    motion.update(false);

    viewport.scrollTop = 100;
    motion.release(0);
    dragSpacer.remove();
    motion.update(false);

    expect(list.style.paddingBottom).toBe("");
    expect(viewport.scrollTop).toBe(0);
  });
});

it("[control:sync-fix-51706] fades a thread across Working and slides its neighbor in place", async () => {
  await using screen = await render(null);
  const list = document.createElement("ul");
  list.style.cssText = "position:relative;margin:0;padding:0";
  const thread = document.createElement("li");
  thread.dataset.sidebarSection = "active";
  thread.style.height = "64px";
  const neighbor = thread.cloneNode();
  if (!(neighbor instanceof HTMLElement)) throw new Error("Missing neighbor");
  list.append(neighbor, thread);
  screen.container.append(list);
  const motion = createSidebarListMotion(list);
  using _motion = { [Symbol.dispose]: () => motion.dispose() };
  motion.update(false);
  thread.dataset.sidebarSection = "working";
  list.prepend(thread);
  motion.update(true);
  const frames = (node: Element | null) => {
    const [animation] = node?.getAnimations() ?? [];
    animation?.pause();
    return animation?.effect instanceof KeyframeEffect
      ? animation.effect.getKeyframes().map((frame) => frame.opacity)
      : [];
  };
  expect(frames(neighbor)).toEqual([undefined, undefined]);
  expect(frames(thread)).toEqual(["0", "1"]);
  expect(frames(list.querySelector('[aria-hidden="true"]'))).toEqual(["1", "0"]);
});
