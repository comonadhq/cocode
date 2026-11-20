import { EnvironmentId } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ConnectDeviceApprovalSettings } from "./ConnectDeviceApprovalSettings";

const denial = "Example Corp's policy does not allow CoCode Connect.";

function DeviceList({ managedReason }: { readonly managedReason: string | undefined }) {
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
      devices={[
        {
          proofKeyThumbprint: "thumbprint-1",
          verificationCode: "JKLM-NPQR",
          client: { deviceType: "desktop", os: "macOS", browser: "Safari" },
          approvedAt: DateTime.makeUnsafe("2026-11-19T10:00:00.000Z"),
        },
      ]}
      canWrite
      managedReason={managedReason}
      requestRevoke={() => {}}
    />
  );
}

it("[control:policy-web-connect-approval] keeps a waiting device from approval and names the policy when Connect is off", async () => {
  await using screen = await render(<DeviceList managedReason={denial} />);
  await expect.element(screen.getByText(denial)).toBeVisible();
  expect(screen.getByText("Approve").element().closest("[inert]")).not.toBeNull();
  await expect.element(screen.getByRole("button", { name: "Deny" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Revoke" })).toBeEnabled();
});

it("lets the host approve a waiting device without a policy", async () => {
  await using screen = await render(<DeviceList managedReason={undefined} />);
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect.element(screen.getByText(denial)).not.toBeInTheDocument();
});
