import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { DiffStatLabel } from "./DiffStatLabel";

it("[control:sync-fix-49915] rounds exact half steps up at each scale and keeps exact accessible counts", async () => {
  await using screen = await render(<DiffStatLabel additions={1150} deletions={1_150_000} />);
  await expect
    .element(screen.getByRole("group", { name: "1150 additions, 1150000 deletions" }))
    .toBeVisible();
  await expect.element(screen.getByText("+1.2k")).toBeVisible();
  await expect.element(screen.getByText("-1.2m")).toBeVisible();
  await screen.rerender(<DiffStatLabel additions={1_150_000_000} deletions={1149} />);
  await expect.element(screen.getByText("+1.2b")).toBeVisible();
  await expect.element(screen.getByText("-1.1k")).toBeVisible();
});
