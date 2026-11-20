import { EnvironmentId } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { ConnectDeviceApprovalSettings } from "./ConnectDeviceApprovalSettings";

const state = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => state.command }));

function setup(result: unknown) {
  state.command.mockReset();
  state.command.mockResolvedValue(result);
}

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

it("tells the approver when the request stopped waiting before the approval reached the host", async () => {
  setup(AsyncResult.success({ approved: false }));
  await using screen = await render(<DeviceList managedReason={undefined} />);
  using notify = vi.spyOn(toastManager, "add").mockReturnValue("test");
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  await vi.waitFor(() =>
    expect(
      notify.mock.calls.map(([toast]) => [toast.type, toast.title, toast.description]),
    ).toEqual([["info", "Request no longer waiting", "It expired or was answered elsewhere."]]),
  );
});
