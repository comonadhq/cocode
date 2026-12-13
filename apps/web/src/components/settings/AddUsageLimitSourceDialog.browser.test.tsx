import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentId } from "@cocode/contracts";
import { AddUsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";

vi.mock("./SecretSourceInput", () => ({
  SecretSourceInput: () => null,
  useSecretSources: () => [],
}));
vi.mock("../../hooks/useSettings", () => ({ useUpdateEnvironmentSettings: () => vi.fn() }));

it("[control:sync-fix-51636] validates a usage endpoint when the browser lacks URL.parse", async () => {
  class BrowserURL extends URL {}
  Object.defineProperty(BrowserURL, "parse", { value: undefined });
  vi.stubGlobal("URL", BrowserURL);
  try {
    await using _screen = await render(
      <AddUsageLimitSourceDialog
        environmentId={EnvironmentId.make("local")}
        environmentLabel="Local"
        sources={{}}
        kind="http"
        open
        onOpenChange={vi.fn()}
      />,
    );
    const field = page.getByLabelText("Endpoint URL");
    const submit = page.getByRole("button", { name: "Add source" });
    await userEvent.fill(field, "invalid");
    await expect.element(submit).toBeDisabled();
    await userEvent.fill(field, "https://example.test/usage");
    await expect.element(submit).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});
