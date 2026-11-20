import type { ManagedPolicySummary } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  configs: new Map<string, { managedPolicy: ManagedPolicySummary }>(),
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimaryEnvironmentId: () => "primary",
}));
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: () => state.configs,
}));

import { SettingsRow } from "./settingsLayout";

function setup(lockedSettings: ReadonlyArray<string> | null) {
  state.configs = new Map(
    lockedSettings === null
      ? []
      : [["primary", { managedPolicy: { organization: "Example Corp", lockedSettings } }]],
  );
}

it("[control:policy-web-locked-setting] shows a setting the policy locks inert with the reason and no reset", async () => {
  setup(["storageCleanup.browserArtifactsAfterDays"]);
  await using screen = await render(
    <SettingsRow
      title="Delete old browser artifacts"
      managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
      resetAction={<button type="button">Reset</button>}
      control={<button type="button">Change</button>}
    />,
  );
  expect(screen.getByText("Change").element().closest("[inert]")).not.toBeNull();
  await expect.element(screen.getByText("Reset")).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByText("Managed by Example Corp.")).toBeVisible();
});

it("leaves an unmanaged control usable", async () => {
  setup(null);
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
