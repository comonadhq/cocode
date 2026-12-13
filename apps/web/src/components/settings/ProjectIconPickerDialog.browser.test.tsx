import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ProjectIconPickerDialog } from "./ProjectIconPickerDialog";

it("[control:sync-fix-52803] exposes a saved nonpreset icon and filters it out of unrelated searches", async () => {
  await using _screen = await render(
    <ProjectIconPickerDialog
      open
      projectName="Editor"
      current={{ kind: "lucide", name: "anchor", color: "red" }}
      onOpenChange={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  const search = page.getByRole("searchbox", { name: "Search Lucide icons" });
  await expect.element(search).toBeVisible();
  const saved = page.getByRole("button", { name: "Anchor", exact: true });
  await vi.waitFor(() =>
    expect(saved.elements().map((el) => el.getAttribute("aria-pressed"))).toEqual(["true"]),
  );
  await userEvent.fill(search, "rocket");
  await vi.waitFor(() => expect(saved.elements()).toHaveLength(0));
});
