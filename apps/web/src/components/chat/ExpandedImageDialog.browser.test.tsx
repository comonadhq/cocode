import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

describe("ExpandedImageDialog", () => {
  it("[control:sync-fix-53795] disables Draw on image when the image fails to load", async () => {
    const file = new File(["not an image"], "shot.png", { type: "image/png" });
    const edit = { file, name: "shot.png", mimeType: "image/png", save: vi.fn() };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            { src: "data:image/png;base64,AAAA", name: "shot.png", mimeType: "image/png", edit },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
    );

    await expect.element(screen.getByText(/could not be loaded|Image unavailable/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Draw on image" })).toBeDisabled();
  });

  it("scrolling pans the image while Ctrl+wheel zooms around the pointer", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: canvas.toDataURL(), name: "large.png" }], index: 0 }}
        onClose={() => {}}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );
    const viewportLocator = screen.getByRole("region", { name: "large.png, zoomable image" });
    const viewport = viewportLocator.element() as HTMLElement;
    const image = screen.getByRole("img", { name: "large.png" }).element() as HTMLElement;
    await vi.waitFor(() => expect(image.style.width).not.toBe(""));
    const fitWidth = image.getBoundingClientRect().width;
    const wheels: { ctrlKey: boolean; canceled: boolean }[] = [];
    const recordWheel = (event: WheelEvent) =>
      wheels.push({ ctrlKey: event.ctrlKey, canceled: event.defaultPrevented });
    document.addEventListener("wheel", recordWheel);
    using _wheelListener = {
      [Symbol.dispose]: () => document.removeEventListener("wheel", recordWheel),
    };
    const pointerFraction = () => {
      const viewportBounds = viewport.getBoundingClientRect();
      const imageBounds = image.getBoundingClientRect();
      return {
        x: (viewportBounds.left + viewportBounds.width / 2 - imageBounds.left) / imageBounds.width,
        y: (viewportBounds.top + viewportBounds.height / 2 - imageBounds.top) / imageBounds.height,
      };
    };
    const scrollToEnd = async (action: () => Promise<void>) => {
      const controller = new AbortController();
      using _listener = { [Symbol.dispose]: () => controller.abort() };
      const completed = new Promise<void>((resolve) => {
        viewport.addEventListener("scrollend", () => resolve(), {
          once: true,
          signal: controller.signal,
        });
      });
      await action();
      await completed;
    };
    const ctrlWheel = async (deltaY: number) => {
      await userEvent.keyboard("{Control>}");
      await scrollToEnd(() => userEvent.wheel(viewportLocator, { delta: { y: deltaY } }));
      await userEvent.keyboard("{/Control}");
    };

    await ctrlWheel(-100);
    expect(wheels.at(-1)).toEqual({ ctrlKey: true, canceled: true });
    const zoomedWidth = image.getBoundingClientRect().width;
    expect(zoomedWidth).toBeCloseTo(fitWidth * Math.E, 0);

    const pan = async (delta: { x: number; y: number }) => {
      const { scrollLeft, scrollTop } = viewport;
      await scrollToEnd(() => userEvent.wheel(viewportLocator, { delta }));
      await vi.waitFor(() => {
        expect(Math.sign(viewport.scrollLeft - scrollLeft)).toBe(Math.sign(delta.x));
        expect(Math.sign(viewport.scrollTop - scrollTop)).toBe(Math.sign(delta.y));
      });
    };
    await pan({ x: 60, y: 0 });
    await pan({ x: 0, y: 60 });
    await pan({ x: -40, y: -40 });
    expect(wheels.filter((wheel) => !wheel.ctrlKey).every((wheel) => !wheel.canceled)).toBe(true);
    expect(image.getBoundingClientRect().width).toBe(zoomedWidth);

    const anchor = pointerFraction();
    await ctrlWheel(-50);
    expect(image.getBoundingClientRect().width).toBeGreaterThan(zoomedWidth);
    expect(pointerFraction().x).toBeCloseTo(anchor.x, 2);
    expect(pointerFraction().y).toBeCloseTo(anchor.y, 2);

    viewport.focus();
    await userEvent.keyboard("0");
    await vi.waitFor(() => expect(image.getBoundingClientRect().width).toBe(fitWidth));
    await userEvent.wheel(viewportLocator, { delta: { y: 120 } });
    expect(wheels.at(-1)).toEqual({ ctrlKey: false, canceled: false });
    expect(image.getBoundingClientRect().width).toBe(fitWidth);
  });

  it("Enter saves after using the canvas following a toolbar click", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async (yOffset: number) => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + yOffset);
      await mouse("mouseMoved", box.left + 40, box.top + yOffset);
      await mouse("mouseReleased", box.left + 40, box.top + yOffset);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    const done = screen.getByRole("button", { name: "Done" });

    for (const yOffset of [12, 36]) await drawStroke(yOffset);

    await userEvent.click(erase);
    await expect.element(erase).toHaveFocus();
    const box = overlay.element().getBoundingClientRect();
    await mouse("mousePressed", box.left + 25, box.top + 36);
    await mouse("mouseReleased", box.left + 25, box.top + 36);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(done).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(done).not.toBeInTheDocument();
  });

  it("saves a drawn arrow and recolored label into the attachment pixels", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const arrow = screen.getByRole("button", { name: "Draw an arrow (A)" });
    await expect.element(arrow).toBeVisible();
    await userEvent.click(arrow);
    await userEvent.click(screen.getByRole("radio", { name: "Red" }));

    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const box = overlay.element().getBoundingClientRect();
    for (const [type, x] of [
      ["mousePressed", 20],
      ["mouseMoved", 140],
      ["mouseReleased", 140],
    ] as const) {
      await cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + box.left + (x / canvas.width) * box.width,
        y: frame.top + box.top + (70 / canvas.height) * box.height,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    }

    await userEvent.click(screen.getByRole("button", { name: "Add a text label (T)" }));
    await userEvent.click(overlay, { position: { x: 12, y: 12 } });
    const label = screen.getByRole("textbox", { name: "Text label" });
    await expect.element(label).toHaveFocus();
    await userEvent.fill(label, "Discard");
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expect.element(label).not.toBeInTheDocument();

    await userEvent.click(overlay, { position: { x: 12, y: 12 } });
    await expect.element(label).toHaveValue("");
    await userEvent.fill(label, "Review");
    await userEvent.click(screen.getByRole("radio", { name: "Green" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));

    await expect.element(screen.getByRole("button", { name: "Done" })).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledOnce();
    const saved = save.mock.calls[0]?.[0];
    if (!saved) throw new Error("Expected a saved annotation");
    expect(saved.name).toBe("shot.png");
    expect(saved.type).toBe("image/png");
    const bitmap = await createImageBitmap(saved);
    using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a canvas context");
    context.drawImage(bitmap, 0, 0);

    expect(Array.from(context.getImageData(70, 70, 1, 1).data)).toEqual([239, 68, 68, 255]);
    expect(Array.from(context.getImageData(131, 66, 1, 1).data)).toEqual([239, 68, 68, 255]);
    const labelPixels = context.getImageData(0, 0, canvas.width, 45).data;
    expect(
      labelPixels.some(
        (red, index) =>
          index % 4 === 0 &&
          red === 34 &&
          labelPixels[index + 1] === 197 &&
          labelPixels[index + 2] === 94 &&
          labelPixels[index + 3] === 255,
      ),
    ).toBe(true);
  });
});
