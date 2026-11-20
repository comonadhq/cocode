import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SettingsRow } from "./settingsLayout";

it("[control:policy-web-locked-setting] shows a managed control inert with the reason and no reset", async () => {
  await using screen = await render(
    <SettingsRow
      title="Require approval for new devices"
      managed="Example Corp's policy does not allow CoCode Connect."
      resetAction={<button type="button">Reset</button>}
      control={<button type="button">Change</button>}
    />,
  );
  expect(screen.getByText("Change").element().closest("[inert]")).not.toBeNull();
  await expect.element(screen.getByText("Reset")).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByText("Example Corp's policy does not allow CoCode Connect."))
    .toBeVisible();
});

it("leaves an unmanaged control usable", async () => {
  await using screen = await render(
    <SettingsRow
      title="Delete old browser artifacts"
      managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
      resetAction={<button type="button">Reset</button>}
      control={<button type="button">Change</button>}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Change" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Reset" })).toBeVisible();
});
