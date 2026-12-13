import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { SidebarFolderDrop } from "./SidebarFolderDrop";

vi.mock("../../hooks/useOpenLocalWorkspace", () => ({
  useOpenLocalWorkspace: () => ({ ready: false }),
}));

it("[control:sync-fix-51218] ignores file drags from a portal and accepts them in the sidebar", async () => {
  const portal = document.createElement("div");
  await using screen = await render(
    <SidebarFolderDrop>
      <button>Sidebar</button>
      {createPortal(<button>Dialog</button>, portal)}
    </SidebarFolderDrop>,
  );
  const send = async (element: Element, event: string) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["test"], "sample.txt"));
    using effect = vi.spyOn(transfer, "dropEffect", "set");
    const drag = new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer: transfer });
    await act(() => element.dispatchEvent(drag));
    return [drag.defaultPrevented, effect.mock.calls.map(([value]) => value)];
  };
  const dialog = portal.querySelector("button");
  if (!dialog) throw new Error("Missing dialog");
  expect(await send(dialog, "dragover")).toEqual([false, []]);
  expect(await send(dialog, "drop")).toEqual([false, []]);
  const sidebar = screen.getByRole("button", { name: "Sidebar" }).element();
  expect(await send(sidebar, "dragover")).toEqual([true, ["copy"]]);
  await expect.element(screen.getByText("Dropping folders needs the desktop app")).toBeVisible();
});
