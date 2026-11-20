import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { AppRouteModal } from "./AppRouteModal";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("[control:selected-account-modal] closes the account before Settings", async () => {
    const settingsPage = (showAccount: boolean) => (
      <AppRouteModal label="Settings">
        {showAccount ? (
          <Dialog defaultOpen>
            <DialogPopup>
              <DialogHeader>
                <DialogTitle>Account</DialogTitle>
              </DialogHeader>
            </DialogPopup>
          </Dialog>
        ) : null}
      </AppRouteModal>
    );
    await using screen = await render(settingsPage(false), { router: "/settings/general" });
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect.element(settings).toHaveFocus();
    await screen.rerender(settingsPage(true));
    const account = page.getByRole("dialog", { name: "Account" });
    await expect.element(account).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(account).not.toBeInTheDocument();
    await expect.element(settings).toHaveAttribute("data-open");
  });

  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  it("returns focus to the opener when Esc closes it", async () => {
    const opener = <button type="button">Open usage</button>;
    await using screen = await render(opener, { router: "/" });
    const openerButton = screen.getByRole("button", { name: "Open usage" });
    (openerButton.element() as HTMLElement).focus();

    await screen.rerender(
      <>
        {opener}
        <AppRouteModal label="Usage">
          <p>Usage</p>
        </AppRouteModal>
      </>,
    );
    await expect.element(page.getByRole("dialog", { name: "Usage" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await expect.element(page.getByRole("dialog", { name: "Usage" })).not.toBeInTheDocument();
    await expect.element(openerButton).toHaveFocus();
  });
});
