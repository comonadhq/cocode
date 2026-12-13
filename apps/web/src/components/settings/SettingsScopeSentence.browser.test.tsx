import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SettingsScopeSentence } from "./SettingsScopeSentence";

const selectScope = vi.hoisted(() => vi.fn());
vi.mock("./SettingsScopeContext", () => ({
  useOptionalSettingsScope: () => ({
    search: {},
    singleEnvironment: false,
    scope: { kind: "all" },
    groups: [],
    selectScope,
  }),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: ["Montréal", "Paris", "Rome", "Tokyo", "London", "Madrid", "Berlin"].map(
      (label, index) => ({
        label,
        environmentId: "host-" + index,
        displayUrl: "https://device-" + index + ".example",
        connection: { phase: "connected" },
        serverConfig: null,
        pinned: false,
      }),
    ),
  }),
}));

it("[control:sync-fix-52201] selects an environment by its unaccented name and retains its id", async () => {
  selectScope.mockReset();
  await using screen = await render(<SettingsScopeSentence />);
  await userEvent.click(screen.getByLabelText(/Environment scope/));
  const query = page.getByPlaceholder("Search environments");
  const montreal = page.getByRole("option", { name: /Montréal/ });
  await expect.element(montreal).toBeVisible();
  await userEvent.fill(query, " montreal ");
  expect(montreal.query()).not.toBeNull();
  expect(page.getByRole("option").elements()).toHaveLength(1);
  await userEvent.clear(query);
  await expect.element(page.getByRole("option", { name: /Paris/ })).toBeVisible();
  await userEvent.fill(query, "device-0");
  await userEvent.click(montreal);
  expect(selectScope.mock.calls).toEqual([[{ machine: "host-0" }]]);
});
