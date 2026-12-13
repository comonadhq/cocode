import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { CustomSnoozeForm } from "./CustomSnoozeForm";

it("[control:sync-fix-52872] does not reuse an earlier duration when the new amount cannot be parsed", async () => {
  const finish = vi.fn();
  await using _screen = await render(<CustomSnoozeForm finish={finish} />);
  await page.getByText("Duration", { exact: true }).click();
  const amount = page.getByLabelText("Snooze for", { exact: true });
  await userEvent.fill(amount, ".");
  await expect.element(amount).toHaveValue(".");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(finish).not.toHaveBeenCalled());
  await expect.element(page.getByText("Enter a positive duration.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(finish).not.toHaveBeenCalled();
  await userEvent.fill(amount, "3");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(finish).toHaveBeenCalledExactlyOnceWith({ snoozedUntil: expect.any(String) }),
  );
});
