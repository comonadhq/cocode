import { EnvironmentId } from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const environmentId = EnvironmentId.make("managed");

vi.mock("~/cloud/publicConfig", async (importOriginal) => ({
  ...(await importOriginal()),
  hasCloudPublicConfig: () => true,
}));
vi.mock("~/cloud/useCloudLinkController", () => ({
  useCloudLinkController: () => ({
    isSignedIn: true,
    linkState: {
      target: { environmentId: "managed" },
      data: { linked: true, managedTunnelActive: true, publishAgentActivity: true },
      error: null,
      isPending: false,
      refresh: () => {},
    },
    linkRevoked: false,
    managedTunnelActive: true,
    managedTunnelOutOfSync: false,
    publishAgentActivity: true,
    holdWebhooksWhileOffline: false,
    operationError: null,
    tunnelLimit: null,
    needsRelayConfiguration: () => false,
    reconcileCloudState: async () => true,
  }),
}));
vi.mock("~/cloud/managedRelayState", async (importOriginal) => ({
  ...(await importOriginal()),
  useManagedTunnelUsage: () => ({ used: null, limit: 1 }),
}));
vi.mock("../clerk/CoCodeConnectAccountPages", () => ({
  useCoCodeConnectAccountPage: () => ({ open: null, portals: null }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentCanConfigureRelay: () => true,
}));
vi.mock("~/state/entities", async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: () =>
    new Map([
      [
        "managed",
        {
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: ["requireConnectDeviceApproval"],
          },
        },
      ],
    ]),
}));

import { CloudLinkRow } from "./SavedEnvironmentRows";

it("keeps the device approval switch inert with the reason when the policy locks it", async () => {
  await using screen = await render(
    <CloudLinkRow
      environmentId={environmentId}
      canReadRelay
      canManageRelay
      connectDeviceApproval={{ required: true, canManage: true }}
    />,
  );
  const approval = screen.getByRole("switch", {
    name: "Require approval for new CoCode Connect devices",
  });
  await expect.element(approval).toBeInTheDocument();
  const inert = approval.element().closest("[inert]");
  expect(inert).not.toBeNull();
  await userEvent.hover(requirePresent(inert?.parentElement));
  await expect.element(page.getByText("Managed by Example Corp.")).toBeVisible();
});
