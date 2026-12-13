import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AgentElapsed } from "./AgentElapsed";

vi.mock("~/i18n/I18nProvider", () => ({ useFormattingLocale: () => "de-DE" }));

it("[control:sync-fix-50182] shows complete tenths of an hour in the selected locale", async () => {
  const agent = {
    status: "completed",
    startedAt: "2026-12-10T00:00:00Z",
    completedAt: "2026-12-10T01:35:59Z",
  } as const;
  await using screen = await render(<AgentElapsed compact agent={agent} />);
  await expect.element(screen.getByText("1,5h")).toBeVisible();
  await screen.rerender(<AgentElapsed agent={agent} />);
  await expect.element(screen.getByText("1h 35m")).toBeVisible();
});
