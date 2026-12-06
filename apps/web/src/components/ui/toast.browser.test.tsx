import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider, toastManager } from "./toast";

describe("toastManager", () => {
  it("shows a toast added before any provider mounted", async () => {
    toastManager.add({ type: "info", title: "Raised before the first render" });

    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);

    await expect.element(page.getByText("Raised before the first render")).toBeVisible();
  });
  it("shows the full recovery instructions when an error requests it", async () => {
    const longDescription = "This machine refused the link. ".repeat(8).trim();
    const whole = `${longDescription} Turn on Linked environments on that machine.`;
    toastManager.add({ type: "error", title: "Clamped error", description: longDescription });
    toastManager.add({
      type: "error",
      title: "Whole error",
      description: whole,
      data: { fullDescription: true },
    });
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    await expect
      .element(page.getByText(longDescription, { exact: true }))
      .toHaveClass("line-clamp-4");
    await expect.element(page.getByText(whole, { exact: true })).not.toHaveClass("line-clamp-4");
  });
});
