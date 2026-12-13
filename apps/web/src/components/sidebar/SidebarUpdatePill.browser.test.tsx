import type { DesktopUpdateState } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { getDesktopUpdateButtonTooltip } from "../desktopUpdate.logic";
const mocks = vi.hoisted(() => {
  const update: DesktopUpdateState = {
    enabled: false,
    status: "disabled",
    channel: "latest",
    currentVersion: "1.0.0",
    hostArch: "x64",
    appArch: "x64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: "This install does not support automatic updates.",
    errorContext: null,
    canRetry: false,
  };
  return { update, hasUpdates: false };
});
vi.mock("../../state/desktopUpdate", () => ({ useDesktopUpdateState: () => mocks.update }));
vi.mock("../../env", async (original) => ({
  ...(await original<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("../ProviderUpdatesAction", () => ({ useCheckProviderUpdates: () => async () => {} }));
vi.mock("./useUpdateEverything", () => ({
  useUpdateEverything: () => ({
    hasUpdates: mocks.hasUpdates,
    summary: "Update everything",
    version: null,
    providerCount: 0,
    rows: [],
    machines: [],
    restarts: [],
  }),
}));
it("[control:sync-fix-52075] hides a disabled desktop check and still offers remote or provider updates", async () => {
  mocks.hasUpdates = false;
  const checkForUpdate = vi.fn(async () => ({ checked: false, state: mocks.update }));
  using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
  await using screen = await render(<SidebarUpdatePill />);
  expect(screen.getByRole("button").elements()).toHaveLength(0);
  expect(getDesktopUpdateButtonTooltip(mocks.update)).toBe(mocks.update.message);
  mocks.hasUpdates = true;
  await screen.rerender(<SidebarUpdatePill key="remote" />);
  const button = screen.getByRole("button", { name: "Update everything" });
  await expect.element(button).toBeVisible();
  await userEvent.click(button);
  await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(checkForUpdate).not.toHaveBeenCalled();
});
