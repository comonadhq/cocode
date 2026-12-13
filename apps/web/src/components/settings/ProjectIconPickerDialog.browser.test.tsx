import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ProjectIconPickerDialog } from "./ProjectIconPickerDialog";

async function saveIcon() {
  const button = page.getByRole("button", { name: "Save icon" }).element();
  if (!(button instanceof HTMLButtonElement)) throw new Error("Expected the Save icon button");
  expect(button).toBeEnabled();
  button.focus();
  await userEvent.keyboard("{Enter}");
}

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

it("[control:sync-fix-52870] replaces a saved custom emoji with a preset and refuses invalid text", async () => {
  const select = vi.fn();
  await using _screen = await render(
    <ProjectIconPickerDialog
      open
      projectName="Editor"
      current={{ kind: "emoji", emoji: "🦭" }}
      onOpenChange={vi.fn()}
      onSelect={select}
    />,
  );
  const custom = page.getByRole("textbox", { name: "Custom emoji" });
  const save = page.getByRole("button", { name: "Save icon" });
  await vi.waitFor(() => expect(custom.element()).toHaveValue("🦭"));
  await userEvent.fill(custom, "invalid");
  await expect.element(custom).toHaveAttribute("aria-invalid", "true");
  await expect.element(save).toBeDisabled();
  await page.getByRole("button", { name: "Robot" }).click();
  await expect.element(custom).toHaveValue("");
  await saveIcon();
  expect(select).toHaveBeenCalledExactlyOnceWith({ kind: "emoji", emoji: "🤖" });
});

it("[control:sync-fix-52913] retains the newly selected icon after the user clears search", async () => {
  const select = vi.fn();
  await using _screen = await render(
    <ProjectIconPickerDialog
      open
      projectName="Editor"
      current={{ kind: "lucide", name: "rocket", color: "red" }}
      onOpenChange={vi.fn()}
      onSelect={select}
    />,
  );
  const search = page.getByRole("searchbox", { name: "Search Lucide icons" });
  await userEvent.fill(search, "anchor");
  const chosen = page.getByRole("button", { name: "Anchor", exact: true });
  await chosen.click();
  await userEvent.clear(search);
  await vi.waitFor(() =>
    expect(chosen.elements().map((el) => el.getAttribute("aria-pressed"))).toEqual(["true"]),
  );
  await saveIcon();
  expect(select).toHaveBeenCalledExactlyOnceWith({ kind: "lucide", name: "anchor", color: "red" });
});
