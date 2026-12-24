import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { TunnelUsageMeter } from "./TunnelUsage";

it("offers to manage tunnels only once every tunnel is in use", async () => {
  const onManageTunnels = vi.fn();
  const meter = (used: number) => (
    <TunnelUsageMeter used={used} limit={3} onManageTunnels={onManageTunnels} />
  );
  await using screen = await render(meter(2));
  const manage = screen.getByRole("button", { name: "Manage tunnels" });
  await expect.element(screen.getByText("2 of 3 tunnels in use")).toBeVisible();
  await expect.element(manage).not.toBeInTheDocument();

  await screen.rerender(meter(3));
  await expect.element(screen.getByText("3 of 3 tunnels in use")).toBeVisible();
  await userEvent.click(manage);
  expect(onManageTunnels).toHaveBeenCalledOnce();
});
