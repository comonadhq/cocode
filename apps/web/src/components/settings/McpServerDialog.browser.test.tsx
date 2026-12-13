import { EnvironmentId } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { useMcpServerDialog } from "./McpServerDialog";

function Editor({ present }: { readonly present: boolean }) {
  const editor = useMcpServerDialog({
    environmentId: EnvironmentId.make("local"),
    names: new Set(present ? ["tracker"] : []),
  });
  return (
    <>
      <button
        type="button"
        onClick={() =>
          editor.edit("tracker", {
            enabled: true,
            transport: { type: "http", url: "https://tracker.example/mcp", headers: [] },
          })
        }
      >
        Edit server
      </button>
      {editor.dialog}
    </>
  );
}

it.each([
  {
    title: "[control:sync-fix-52292] blocks a save after another client removes the MCP server",
    replaced: false,
  },
  {
    title:
      "[control:sync-fix-52388] blocks a stale edit when another MCP server takes the same name",
    replaced: true,
  },
])("$title", async ({ replaced }) => {
  await using screen = await render(<Editor present />);
  const edit = screen.getByRole("button", { name: "Edit server" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await edit.click();
  await expect.element(save).toBeEnabled();
  await screen.rerender(<Editor present={false} />);
  await expect.element(save).toBeDisabled();
  await expect.element(page.getByRole("alert")).toBeVisible();
  if (replaced) {
    await screen.rerender(<Editor present />);
    await expect.element(save).toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();
    await edit.click();
    await expect.element(save).toBeEnabled();
  }
});
