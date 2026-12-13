import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { useCommandPaletteSettingsItems } from "./CommandPaletteSettingsItems";

vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [
    { id: "panel-animations", title: "Panel animations", to: "/settings/appearance" },
  ],
}));

function Result() {
  const [row] = useCommandPaletteSettingsItems(true);
  if (!row) throw new Error("Missing result");
  return (
    <button onClick={row.run}>
      {row.title} / {row.description}
    </button>
  );
}

it("[control:sync-fix-53311] names only the section in a settings result and opens the matched row", async () => {
  await using screen = await render(<Result />);
  const item = screen.getByRole("button");
  expect(item.element().textContent).toBe("Panel animations / Appearance");
  await item.click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.href).toBe("/settings/appearance#panel-animations"),
  );
});
