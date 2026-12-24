/// <reference lib="dom" />
import { expect } from "e2e";

import {
  expectHeldImageCompressions,
  finishImageCompression,
  holdImageCompression,
} from "./image-compression-hold.ts";
import { test, WEB } from "./cocode.ts";

test(
  "An image chosen in the previous thread leaves focus where it is in the current thread",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    await browser.addInitScript(() => {
      const WorkerConstructor = window.Worker;
      window.Worker = class extends WorkerConstructor {
        constructor(url: string | URL, options?: WorkerOptions) {
          if (String(url).includes("imageCompression.worker")) {
            throw new DOMException("Use main-thread image preparation in this scenario");
          }
          super(url, options);
        }
      };
    });
    await holdImageCompression(browser);
    const project = await cocode.project("demo");
    await cocode.open();
    await browser.locator("[data-chat-provider-model-picker-label]").first().tap();
    await screen.getByRole("option", /Multi turn/).waitFor();
    await browser.keyboard.press("Escape");
    const source = await cocode.thread({
      project,
      title: "Image work",
      messages: ["First thread prompt"],
    });
    await cocode.thread({ project, title: "Other work", messages: ["Second thread prompt"] });
    await cocode.open(source);

    const input = '[data-chat-composer-form] input[type="file"]';
    await browser.locator(input).waitFor({ state: "attached" });
    await browser.evaluate(async (selector) => {
      const picker = document.querySelector<HTMLInputElement>(selector);
      if (!picker) throw new Error("No composer file input");
      const canvas = new OffscreenCanvas(2200, 20);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No 2D canvas context");
      context.fillRect(0, 0, canvas.width, canvas.height);
      const files = new DataTransfer();
      files.items.add(
        new File([await canvas.convertToBlob({ type: "image/png" })], "screenshot.png", {
          type: "image/png",
        }),
      );
      picker.files = files.files;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      return null;
    }, input);
    await expectHeldImageCompressions(browser, 1);

    await screen.getByRole("button", "Other work", { exact: false }).tap();
    await screen.getByText("Second thread prompt", { exact: true }).tap();
    const focusedComposer = browser.locator(
      '[data-chat-composer-form="true"] [contenteditable="true"]:focus',
    );
    await focusedComposer.waitFor({ state: "hidden" });
    await finishImageCompression(browser);

    await app.screenshot("other-thread-after-image-prepares");
    await expect(focusedComposer).toBeHidden();
  },
);
