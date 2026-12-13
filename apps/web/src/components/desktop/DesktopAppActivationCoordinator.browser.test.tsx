import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import { Route } from "../../routes/__root";

vi.mock("../../localEnvironment", () => ({ isLocalEnvironmentDisabled: () => true }));
vi.mock("../../hooks/useOpenLocalWorkspace", () => ({
  useOpenLocalWorkspace: () => ({ ready: true }),
}));
vi.mock("../../components/promptLinks/HostedPromptLinkLanding", () => ({
  useHostedPromptLinkLanding: () => null,
}));
vi.mock("../../components/AppSidebarLayout", () => ({ AppSidebarLayout: () => null }));
vi.mock("../../components/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("../../components/CustomSnoozeDialog", () => ({ CustomSnoozeDialogHost: () => null }));
vi.mock("../../components/ThreadPopoutHost", () => ({ ThreadPopoutHost: () => null }));
vi.mock("../../components/ThreadGroupDialog", () => ({ ThreadGroupDialogHost: () => null }));
vi.mock("../../components/chat/GuestShareControls", () => ({ GuestShareDialogHost: () => null }));
vi.mock("../../components/chat/ThreadWorkspaceDialog", () => ({
  ThreadWorkspaceDialogHost: () => null,
}));
vi.mock("../../components/chat/ThreadHandoffDialog", () => ({
  ThreadHandoffDialogHost: () => null,
}));
vi.mock("../../components/AddProjectToMachineDialog", () => ({
  AddProjectToMachineDialogHost: () => null,
}));
vi.mock("../../components/ConfirmDialogHost", () => ({ ConfirmDialogHost: () => null }));
vi.mock("../../components/WorktreeLayoutApprovalDialogHost", () => ({
  WorktreeLayoutApprovalDialogHost: () => null,
}));
vi.mock("../../components/DevReplayHost", () => ({ DevReplayHost: () => null }));
vi.mock("../../components/onboarding/FirstRunGate", () => ({
  FirstRunGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/cloud/ConnectOnboardingDialog", () => ({
  ConnectOnboardingDialog: () => null,
}));
vi.mock("../../components/cloud/RelayClientInstallDialog", () => ({
  RelayClientInstallDialog: () => null,
}));
vi.mock("../../components/desktop/SshPasswordPromptDialog", () => ({
  SshPasswordPromptDialog: () => null,
}));
vi.mock("../../components/desktop/SnapShotCoordinator", () => ({
  SnapShotCoordinator: () => null,
}));
vi.mock("../../components/desktop/DesktopWebLinkCoordinator", () => ({
  DesktopWebLinkCoordinator: () => null,
}));
vi.mock("../../components/desktop/RunningThreadKeepAlive", () => ({
  RunningThreadKeepAlive: () => null,
}));
vi.mock("../../components/ReopenClosedViewShortcut", () => ({
  ReopenClosedViewShortcut: () => null,
}));
vi.mock("../../components/ProjectCloneToastCoordinator", () => ({
  ProjectCloneToastCoordinator: () => null,
}));
vi.mock("../../components/ConnectDeviceApprovalCoordinator", () => ({
  ConnectDeviceApprovalCoordinator: () => null,
}));
vi.mock("../../components/settings/ChatGptWelcomeCoordinator", () => ({
  ChatGptWelcomeCoordinator: () => null,
}));
vi.mock("../../components/settings/ThemeEditorHost", () => ({ ThemeEditorHost: () => null }));
vi.mock("../../components/settings/sharedContext/SharedContextActionHost", () => ({
  SharedContextActionHost: () => null,
}));
it("[control:sync-fix-51816] keeps desktop activation ready while leaving Welcome", async () => {
  const Root = Route.options.component;
  if (!Root) throw new Error("Missing root route");
  using _route = vi
    .spyOn(Route, "useRouteContext")
    .mockReturnValue({ authGateState: { status: "hosted-static" } });
  const readiness: boolean[] = [];
  using _bridge = stubGlobal("desktopBridge", {
    appActivation: {
      onRequest: () => () => undefined,
      setReady: async (ready: boolean) => {
        readiness.push(ready);
      },
    },
  });
  await using screen = await render(<Root />, { router: "/welcome" });
  const router = screen.router;
  if (!router) throw new Error("Missing test router");
  await vi.waitFor(() => expect(readiness).toEqual([true]));
  await act(() => router.navigate({ to: "/" }));
  expect(router.state.location.pathname).toBe("/");
  expect(readiness).toEqual([true]);
  await screen.unmount();
  expect(readiness).toEqual([true, false]);
});
