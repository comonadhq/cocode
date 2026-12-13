import { DEFAULT_UNIFIED_SETTINGS } from "@cocode/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ confirm: vi.fn(), update: vi.fn() }));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettingsAvailable: () => true,
}));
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
    scope: { kind: "global" },
    targets: [],
    connectedEnvironments: [
      {
        serverConfig: {
          environment: { capabilities: {} },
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

import { ThreadsSettingsPanel, useSettingsRestore } from "./SettingsPanels";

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

it("[control:sync-fix-50397] keeps the auto-settle draft open through IME Enter and Escape", async () => {
  state.update.mockReset();
  const dismiss = vi.fn();
  await using screen = await render(
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape") dismiss();
      }}
    >
      <ThreadsSettingsPanel />
    </div>,
  );
  const days = screen.getByLabelText("Days of inactivity before auto-settle");
  await days.fill("14");
  await expect.element(days).toHaveFocus();
  await expect.element(days).toHaveValue(14);
  for (const modifier of [{ keyCode: 229 }, { isComposing: true }]) {
    for (const key of ["Enter", "Escape"]) {
      days
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...modifier }));
    }
  }
  expect(state.update).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  await expect.element(days).toHaveValue(14);
  await userEvent.keyboard("{Enter}");
  expect(state.update).toHaveBeenCalledWith(
    { sidebarAutoSettleAfterDays: 14 },
    { onFailed: expect.any(Function) },
  );
});
