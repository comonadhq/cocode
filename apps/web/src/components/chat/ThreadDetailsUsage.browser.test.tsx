import { deriveLatestContextWindowSnapshot } from "@cocode/client-runtime/state/context-window";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

it("[control:sync-usage-50351] updates the context tooltip when the provider stops reporting cached or output tokens", async () => {
  const usage = deriveLatestContextWindowSnapshot([], {
    usedTokens: 420,
    maxTokens: 2_000,
    inputTokens: 420,
    cachedInputTokens: 120,
    outputTokens: 0,
    updatedAt: "2026-12-10T00:00:00.000Z",
  });
  if (!usage) throw new Error("Missing context usage");
  await using screen = await render(<ThreadDetailsContext usage={usage} />);
  await userEvent.hover(screen.getByLabelText("Context: 21% used"));
  await expect.element(page.getByText("420 of 2,000 tokens")).toBeVisible();
  await expect.element(page.getByText("Input: 420, 120 cached")).toBeVisible();
  await expect.element(page.getByText("Output: 0")).toBeVisible();

  await screen.rerender(
    <ThreadDetailsContext usage={{ ...usage, cachedInputTokens: 0, outputTokens: null }} />,
  );
  await expect.element(page.getByText("Input: 420", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/cached|Output:/)).not.toBeInTheDocument();
});
