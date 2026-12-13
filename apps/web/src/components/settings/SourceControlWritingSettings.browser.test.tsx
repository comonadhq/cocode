import "~/index.css";
import { DEFAULT_UNIFIED_SETTINGS } from "@cocode/contracts/settings";
import { ProviderInstanceId } from "@cocode/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { SourceControlWritingSettingsSection } from "./SourceControlWritingSettings";

const state = vi.hoisted(() => ({ available: true, update: vi.fn() }));
const model = { instanceId: ProviderInstanceId.make("codex"), model: "writer" };
function setup() {
  state.available = true;
  state.update.mockReset();
}
vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    sourceControlWriterModelSelection: state.available ? null : model,
  }),
  useScopedSettingsMixed: (keys: string[]) => keys.includes("sourceControlWriterModelSelection"),
  useUpdateScopedSettings: () => state.update,
}));
vi.mock("./SettingsScopeContext", () => ({
  useSettingsScope: () => ({
    connectedEnvironments: [{}, {}],
    targets: [],
    environment: { environmentId: "test" },
  }),
}));
vi.mock("../../state/environments", () => ({ useEnvironmentProviders: () => new Map() }));
vi.mock("./useScopedModelAvailability", () => ({ useScopedModelDisabledReason: () => () => null }));
vi.mock("../../textGenerators", () => ({
  useTextGenerationTargets: () => ({
    providers: [],
    entries: state.available
      ? [{ instanceId: model.instanceId, enabled: true, isAvailable: true }]
      : [],
  }),
}));
vi.mock("../../modelSelection", () => ({
  resolveAppModelSelectionState: () => model,
  getTextGenerationModelOptionsByInstance: () => new Map(),
}));
vi.mock("../chat/ProviderModelPicker", () => ({
  ProviderModelPicker: ({
    triggerLabel,
    triggerAriaLabel,
  }: {
    triggerLabel: string;
    triggerAriaLabel: string;
  }) => <button aria-label={triggerAriaLabel}>{triggerLabel}</button>,
}));
vi.mock("./settingsLayout", () => ({
  SETTINGS_PICKER_TRIGGER_CLASSNAME: "",
  SettingResetButton: () => null,
  SettingsRow: ({ control }: { control: ReactNode }) => control,
  SettingsSection: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./AdvancedSettings", () => ({
  AdvancedSettings: ({ children }: { children: ReactNode }) => children,
}));

it("[control:sync-fix-53845] resolves mixed writer models across targets and disables selection without a provider", async () => {
  setup();
  await using screen = await render(<SourceControlWritingSettingsSection />);
  const toggle = screen.getByRole("switch", { name: "Use a separate source control writer model" });
  const picker = screen.getByRole("button", { name: "Source control writer model" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "mixed");
  await expect.element(picker).toHaveTextContent("Mixed");
  await toggle.click();
  expect(state.update).toHaveBeenCalledExactlyOnceWith({
    sourceControlWriterModelSelection: model,
  });
  state.available = false;
  await act(() => screen.rerender(<SourceControlWritingSettingsSection />));
  await expect.element(toggle).toHaveAttribute("aria-checked", "mixed");
  await expect.element(toggle).toBeDisabled();
  await expect.element(picker).not.toBeInTheDocument();
});
