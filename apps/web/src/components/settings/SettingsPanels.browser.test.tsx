import { DEFAULT_UNIFIED_SETTINGS } from "@cocode/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ confirm: vi.fn(), update: vi.fn() }));

vi.mock("./useScopedSettings", async (importOriginal) => ({
  ...(await importOriginal()),
  useScopedSettings: () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    enableAgentBrowserAccess: false,
    defaultThreadEnvMode: "worktree",
  }),
  useUpdateScopedSettings: () => state.update,
}));
vi.mock("./SettingsScopeContext", async (importOriginal) => ({
  ...(await importOriginal()),
  useSettingsScope: () => ({
    connectedEnvironments: [
      {
        serverConfig: {
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: ["enableAgentBrowserAccess"],
          },
        },
      },
    ],
  }),
}));
vi.mock("../../localApi", async (importOriginal) => ({
  ...(await importOriginal()),
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));

import { useSettingsRestore } from "./SettingsPanels";

function RestoreDefaults() {
  const { restoreDefaults } = useSettingsRestore();
  return (
    <button type="button" onClick={() => void restoreDefaults()}>
      Restore
    </button>
  );
}

it("restores only the settings the policy leaves open", async () => {
  state.confirm.mockReset().mockResolvedValue(true);
  state.update.mockReset();
  await using screen = await render(<RestoreDefaults />);
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  await vi.waitFor(() => expect(state.update).toHaveBeenCalledTimes(1));
  expect(state.confirm.mock.calls[0]?.[0]).toBe(
    "Restore default settings?\nThis will reset: New thread mode.",
  );
  const patch = state.update.mock.calls[0]?.[0];
  expect(patch).not.toHaveProperty("enableAgentBrowserAccess");
  expect(patch).toHaveProperty(
    "defaultThreadEnvMode",
    DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode,
  );
});
