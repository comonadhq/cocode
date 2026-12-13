import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { useRenderedSettingsPathname } from "./useRenderedSettingsPathname";
import { SettingsScopeSentence } from "./SettingsScopeSentence";

vi.mock(import("./useRenderedSettingsPathname"), { spy: true });
const measurements = vi.hoisted(() => ({ reads: 0 }));
const selectScope = vi.hoisted(() => vi.fn());
vi.mock("./SettingsScopeContext", () => {
  const groups = Array.from({ length: 300 }, (_, index) => ({
    projectKey: `id-${index}`,
    get displayName() {
      measurements.reads += 1;
      return index < 2 ? "Shared" : `Project-${index}`;
    },
    title: `Project-${index}`,
    workspaceRoot: `/work/${index}`,
    environmentId: "host-0",
    faviconPath: null,
    projectIcon: null,
    memberProjects: [{ environmentId: "host-0", workspaceRoot: `/work/${index}` }],
  }));
  const useSettingsScope = () => ({
    search: {},
    singleEnvironment: false,
    scope: { kind: "all" },
    groups,
    selectScope,
  });
  return { useOptionalSettingsScope: useSettingsScope, useSettingsScope };
});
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

it("[control:sync-fix-51877-settings] keeps duplicate project names distinct in a filtered settings scope", async () => {
  selectScope.mockReset();
  measurements.reads = 0;
  await using screen = await render(<SettingsScopeSentence />);
  const reads = measurements.reads;
  await userEvent.click(screen.getByLabelText(/Project scope/));
  const query = page.getByPlaceholder("Search projects");
  await expect.element(query).toHaveFocus();
  const options = page.getByRole("option");
  await vi.waitFor(() => expect(options.elements().length).toBeGreaterThan(3));
  const mounted = options.elements().length;
  await userEvent.fill(query, "Shared");
  await expect.element(options).toHaveLength(2);
  await userEvent.click(page.getByRole("option", { name: /Shared.*work\/1/ }));
  expect(selectScope.mock.calls).toEqual([[{ project: "id-1" }]]);
  expect(reads).toBeLessThan(3000);
  expect(mounted).toBeLessThan(40);
});
it("[control:sync-fix-51877-notice] offers scoped settings for projects with the same name in linear work", async () => {
  selectScope.mockReset();
  measurements.reads = 0;
  await using screen = await render(
    <SettingsScopeNotice inline target="project">
      Select project
    </SettingsScopeNotice>,
  );
  const reads = measurements.reads;
  await userEvent.click(screen.getByRole("button", { name: /Shared.*work\/0/ }));
  expect(selectScope.mock.calls).toEqual([[{ project: "id-0" }]]);
  expect(reads).toBeLessThan(3000);
});

it("[control:sync-fix-52433] hides the scope controls on licenses and restores them on Labs", async () => {
  selectScope.mockReset();
  await vi.mocked(useRenderedSettingsPathname).withImplementation(
    () => "/settings/open-source-licenses",
    async () => {
      await using screen = await render(<SettingsScopeSentence />);
      expect(screen.getByLabelText(/Environment scope/).query()).toBeNull();
      expect(screen.getByLabelText(/Project scope/).query()).toBeNull();
    },
  );
  await vi.mocked(useRenderedSettingsPathname).withImplementation(
    () => "/settings/labs",
    async () => {
      await using screen = await render(<SettingsScopeSentence />);
      await expect.element(screen.getByLabelText(/Environment scope/)).toBeVisible();
      await expect.element(screen.getByLabelText(/Project scope/)).toBeVisible();
    },
  );
});
