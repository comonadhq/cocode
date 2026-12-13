import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SnoozePresetsRow } from "./SnoozePresetsSettings";

const { settings } = vi.hoisted(() => ({ settings: vi.fn() }));
vi.mock("./useScopedSettings", () => ({
  useScopedSettings: settings,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => vi.fn(),
}));
vi.mock("./settingsLayout", () => ({
  SettingsRow: ({ control, children }: { control: React.ReactNode; children: React.ReactNode }) => (
    <>
      {control}
      {children}
    </>
  ),
  SettingResetButton: () => null,
}));

it("[control:sync-fix-52335] keeps a half-typed amount when another preset changes", async () => {
  const presets = (second: number) => ({
    snoozePresets: [
      { kind: "after", minutes: 10 },
      { kind: "after", minutes: second },
    ],
  });
  settings.mockReset().mockReturnValue(presets(20));
  await using screen = await render(<SnoozePresetsRow />);
  const amount = page.getByLabelText("Amount", { exact: true }).first();
  await userEvent.fill(amount, "17");
  await expect.element(amount).toHaveValue("17");
  settings.mockReturnValue(presets(35));
  await screen.rerender(<SnoozePresetsRow />);
  await vi.waitFor(() =>
    expect(
      page
        .getByLabelText("Amount", { exact: true })
        .elements()
        .map((field) => (field instanceof HTMLInputElement ? field.value : null)),
    ).toEqual(["17", "35"]),
  );
});
