import { setManagedRelaySession } from "@cocode/client-runtime/relay";
import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useManagedTunnelUsage } from "../../cloud/managedRelayState";
import { TunnelUsageMeter } from "./TunnelUsage";

vi.hoisted(() => vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-tunnel-usage.test"));

const STUDIO_MAC = {
  environmentId: "studio-mac",
  label: "Studio Mac",
  endpoint: {
    httpBaseUrl: "https://studio-mac.example.test",
    wsBaseUrl: "wss://studio-mac.example.test",
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-10-02T09:00:00.000Z",
};

function AccountTunnelUsage() {
  const { used, limit } = useManagedTunnelUsage();
  return used === null ? null : (
    <TunnelUsageMeter used={used} limit={limit} onManageTunnels={null} />
  );
}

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

it.each([
  ["the limit that the relay sends", { maxTunnels: 10 }, "1 of 10 tunnels in use"],
  ["the default limit when an older relay sends none", {}, "1 of 3 tunnels in use"],
])("counts the tunnels of an account against %s", async (_limit, limit, usage) => {
  using stack = new DisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  setManagedRelaySession(registry, {
    accountId: "account-1",
    readClerkToken: () => Promise.resolve("access-token"),
  });
  const realFetch = globalThis.fetch;
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    return url.pathname === "/v1/environments"
      ? Response.json({ environments: [STUDIO_MAC], ...limit })
      : realFetch(input, init);
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <AccountTunnelUsage />
    </RegistryContext>,
  );

  await expect.element(screen.getByText(usage)).toBeVisible();
});
