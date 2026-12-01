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
const noopRevoke = () => {};

function DeviceList({
  managedReason,
  canWrite = true,
  requestRevoke = noopRevoke,
}: {
  readonly managedReason: string | undefined;
  readonly canWrite?: boolean;
  readonly requestRevoke?: (title: string, revoke: () => Promise<void>) => void;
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
      devices={[
        {
          proofKeyThumbprint: "thumbprint-current",
          verificationCode: "CURR-1111",
          client: { deviceType: "mobile", os: "iOS", label: "My iPhone" },
          approvedAt: DateTime.makeUnsafe("2026-11-18T10:00:00.000Z"),
          current: true,
        },
        {
          proofKeyThumbprint: "thumbprint-1",
          verificationCode: "JKLM-NPQR",
          client: { deviceType: "desktop", os: "macOS", browser: "Safari" },
          approvedAt: DateTime.makeUnsafe("2026-11-19T10:00:00.000Z"),
        },
      ]}
      canWrite={canWrite}
      managedReason={managedReason}
      requestRevoke={requestRevoke}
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

it("[control:s2-web-connect-devices] marks the current device without a self-revoke button and disables actions when read-only", async () => {
  const revokes: Array<string> = [];
  await using screen = await render(
    <DeviceList
      managedReason={undefined}
      requestRevoke={(title) => {
        revokes.push(title);
      }}
    />,
  );
  await expect.element(screen.getByText("This device")).toBeVisible();
  expect(screen.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Revoke" }));
  expect(revokes).toEqual(["Revoke macOS?"]);

  await screen.rerender(<DeviceList managedReason={undefined} canWrite={false} />);
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Deny" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Revoke" })).toBeDisabled();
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
