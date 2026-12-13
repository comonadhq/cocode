import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentId } from "@cocode/contracts";
import { TextGeneratorsSettings } from "./TextGeneratorsSettings";

const { settings, configs, save } = vi.hoisted(() => ({
  settings: vi.fn(),
  configs: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: settings,
  useUpdateEnvironmentSettings: () => save,
}));
vi.mock("../../state/entities", () => ({ useServerConfigs: configs }));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SettingsRow: ({ control }: { control: React.ReactNode }) => <>{control}</>,
}));

it("[control:sync-fix-52921] toggles existing generators with update-only writes on servers that support them", async () => {
  const id = EnvironmentId.make("local");
  const config = {
    enabled: true,
    label: "Writer",
    kind: "openaiCompatible",
    baseUrl: "https://example.test/v1",
    apiKey: "",
  };
  const hosts = (textGeneratorUpdates: boolean) =>
    new Map([[id, { environment: { capabilities: { textGeneratorUpdates } } }]]);
  settings.mockReset().mockReturnValue({ textGenerators: { writer: config } });
  configs.mockReset().mockReturnValue(hosts(true));
  save.mockReset();
  const panel = () => (
    <TextGeneratorsSettings
      environmentId={id}
      environmentLabel="Local"
      providers={[]}
      readOnly={false}
    />
  );
  await using screen = await render(panel());
  const toggle = page.getByRole("switch", { name: "Enable Writer" });
  const control = toggle.element();
  if (!(control instanceof HTMLElement)) throw new Error("Expected a switch");
  control.focus();
  await userEvent.keyboard(" ");
  const disabled = { ...config, enabled: false };
  expect(save).toHaveBeenCalledExactlyOnceWith({
    textGenerators: { writer: { update: disabled } },
  });
  configs.mockReturnValue(hosts(false));
  await screen.rerender(panel());
  await userEvent.keyboard(" ");
  expect(save).toHaveBeenLastCalledWith({ textGenerators: { writer: disabled } });
});
