/// <reference lib="dom" />
// Holds pasted-image compression open in the page, so a scenario can act while an image is
// still preparing, then tells it when every image decode, encode and read has settled.
import { expect } from "e2e";
import type { Browser } from "@e2e-dev/web";

interface CompressionHold {
  readonly release: () => void;
  released: boolean;
  compressionDecodes: number;
  inFlight: number;
}

declare global {
  interface Window {
    compressionHold?: CompressionHold;
  }
}

/** Installs the hold before the app loads; call before `cocode.open`. */
export const holdImageCompression = (browser: Browser) =>
  browser.addInitScript(() => {
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const hold: CompressionHold = {
      release: () => {
        hold.released = true;
        release();
      },
      released: false,
      compressionDecodes: 0,
      inFlight: 0,
    };
    window.compressionHold = hold;
    const track = async <T>(work: () => Promise<T>) => {
      hold.inFlight++;
      try {
        return await work();
      } finally {
        hold.inFlight--;
      }
    };

    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = (
      source: ImageBitmapSource,
      optionsOrX?: ImageBitmapOptions | number,
      y?: number,
      width?: number,
      height?: number,
      options?: ImageBitmapOptions,
    ) =>
      track(async () => {
        if (typeof optionsOrX === "number") {
          if (y === undefined || width === undefined || height === undefined) {
            throw new Error("The crop dimensions are missing.");
          }
          return decode(source, optionsOrX, y, width, height, options);
        }
        // A placeholder thumbnail does not set an orientation.
        if (optionsOrX?.imageOrientation === undefined) return decode(source, optionsOrX);
        await released;
        const bitmap = await decode(source, optionsOrX);
        hold.compressionDecodes++;
        return bitmap;
      });

    const convertToBlob = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = function (options) {
      return track(() => convertToBlob.call(this, options));
    };
    const readAsDataURL = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (blob) {
      hold.inFlight++;
      this.addEventListener("loadend", () => hold.inFlight--, { once: true });
      readAsDataURL.call(this, blob);
    };
  });

/** Pastes a PNG wider than the 2000 px attachment limit into the focused composer. */
export const pasteWideScreenshot = (browser: Browser) =>
  browser.evaluate(async () => {
    const canvas = new OffscreenCanvas(2200, 20);
    const drawing = canvas.getContext("2d");
    if (drawing === null) throw new Error("Could not draw the fixture image.");
    drawing.fillRect(0, 0, 2200, 20);
    const file = new File([await canvas.convertToBlob({ type: "image/png" })], "screenshot.png", {
      type: "image/png",
    });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    const editor = document.querySelector('[contenteditable="true"]');
    if (!editor) throw new Error("No composer editor to paste into");
    return editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  });

/**
 * Lets the held compression finish and waits until it has. What follows the last tracked step
 * is synchronous or microtask-only, so the app has applied the result by the next evaluate.
 */
export const finishImageCompression = async (browser: Browser) => {
  await browser.evaluate(() => {
    const hold = window.compressionHold;
    if (hold === undefined) throw new Error("The compression hold was not installed.");
    hold.release();
    return null;
  });
  await expect
    .poll(() =>
      browser.evaluate(() => {
        const hold = window.compressionHold;
        return (
          hold !== undefined && hold.released && hold.compressionDecodes > 0 && hold.inFlight === 0
        );
      }),
    )
    .toBe(true);
};
