import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { authEnvironment } from "~/state/auth";
import { toastManager } from "../ui/toast";
import { ConnectDeviceApprovalSettings } from "./ConnectDeviceApprovalSettings";

const denial = "Example Corp's policy does not allow CoCode Connect.";

function DeviceList({
  managedReason,
  canWrite = true,
}: {
  readonly managedReason: string | undefined;
  readonly canWrite?: boolean;
}) {
  return (
    <ConnectDeviceApprovalSettings
      environmentId={EnvironmentId.make("environment-a")}
      requests={[
        {
          id: "link-1",
          scopes: [],
          subject: "cocode-connect",
          createdAt: "2026-11-20T10:00:00.000Z",
          expiresAt: "2026-11-20T10:10:00.000Z",
          connectDeviceRequest: {
            verificationCode: "ABCD-EFGH",
            client: { deviceType: "mobile", os: "iOS" },
          },
        },
      ]}
      canWrite={canWrite}
      managedReason={managedReason}
    />
  );
}

it("[control:policy-web-connect-approval] keeps a waiting device from approval and names the policy when Connect is off", async () => {
  await using screen = await render(<DeviceList managedReason={denial} />);
  await expect.element(screen.getByText(denial)).toBeVisible();
  expect(screen.getByText("Approve").element().closest("[inert]")).not.toBeNull();
  await expect.element(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
});

it("disables both answers on a read-only connection", async () => {
  await using screen = await render(<DeviceList managedReason={undefined} canWrite={false} />);
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
});

it("lets the host approve a waiting device without a policy", async () => {
  await using screen = await render(<DeviceList managedReason={undefined} />);
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect.element(screen.getByText(denial)).not.toBeInTheDocument();
});

it("tells the approver when the request stopped waiting before the approval reached the host", async () => {
  using _approve = vi
    .spyOn(authEnvironment.approveConnectDevice, "run")
    .mockReturnValue(Effect.succeed({ approved: false }));
  await using screen = await render(<DeviceList managedReason={undefined} />);
  using notify = vi.spyOn(toastManager, "add").mockReturnValue("test");
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  await vi.waitFor(() =>
    expect(
      notify.mock.calls.map(([toast]) => [toast.type, toast.title, toast.description]),
    ).toEqual([["info", "Request no longer waiting", "It expired or was answered elsewhere."]]),
  );
});
