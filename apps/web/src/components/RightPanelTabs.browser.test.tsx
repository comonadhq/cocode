import "~/index.css";

import { EnvironmentId } from "@cocode/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@cocode/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render, stubGlobal } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { subscribePreviewAction } from "./preview/previewActionBus";

const navigateHistory = vi.hoisted(() => vi.fn());
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));

const BROWSER_SURFACE: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};
const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };

function panel(activeSurface: RightPanelSurface, overrides?: Partial<RightPanelTabsProps>) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces: [BROWSER_SURFACE, DIFF_SURFACE],
    environmentId: EnvironmentId.make("environment-local"),
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: (
      <div data-testid="surface-content">
        <canvas data-testid="page-canvas" onMouseUp={(event) => event.preventDefault()} />
        <InputGroup>
          <InputGroupInput aria-label="Address" />
          <InputGroupAddon data-testid="address-addon" align="inline-end" />
        </InputGroup>
      </div>
    ),
  };
  return <RightPanelTabs {...props} {...overrides} />;
}

// Chromium focuses on an uncancelled mousedown and runs history back/forward on an
// uncancelled button 3/4 mouseup.
function releaseThumbButton(
  target: Element,
  button: 3 | 4,
): { focusMoved: boolean; routerMoved: boolean } {
  const focused = document.activeElement;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(down);
  target.dispatchEvent(up);
  return {
    focusMoved: !down.defaultPrevented || document.activeElement !== focused,
    routerMoved: !up.defaultPrevented,
  };
}

const STAYS_PUT = { focusMoved: false, routerMoved: false };

describe("right panel thumb buttons", () => {
  it("go back and forward in the active browser tab instead of the app router", async () => {
    const actions: string[] = [];
    using _subscription = { [Symbol.dispose]: subscribePreviewAction((a) => actions.push(a)) };
    await using screen = await render(panel(BROWSER_SURFACE));
    const tabStrip = screen.container.querySelector("[data-right-panel-tabbar]")!;
    const content = screen.getByTestId("surface-content").element();

    expect(releaseThumbButton(tabStrip, 3)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(content, 4)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(screen.getByTestId("address-addon").element(), 3)).toEqual(STAYS_PUT);
    expect(actions).toEqual(["back", "forward", "back"]);

    releaseThumbButton(screen.getByTestId("page-canvas").element(), 3);
    expect(actions).toEqual(["back", "forward", "back"]);
  });
});

describe("add surface launcher", () => {
  it("hides the button, closes the open menu and stops taking Mod+T and the desktop menu action once no surface can be added", async () => {
    const menuListeners = new Set<(action: string) => void>();
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentBootstraps: () => [],
      onMenuAction: (listener: (action: string) => void) => {
        menuListeners.add(listener);
        return () => menuListeners.delete(listener);
      },
    });
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const tabs = (sideChatAvailable: boolean) => (
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        browserAvailable={false}
        terminalAvailable={false}
        diffAvailable={false}
        filesAvailable={false}
        pullRequestAvailable={false}
        pullRequestsAvailable={false}
        deviceAvailable={false}
        onAddSideChat={() => {}}
        sideChatAvailable={sideChatAvailable}
      >
        {null}
      </RightPanelTabs>
    );
    const pressModT = async () => {
      const event = new KeyboardEvent("keydown", {
        key: "t",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      await act(() => {
        document.body.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    await using screen = await render(tabs(true));
    const addButton = screen.getByRole("button", { name: "Add panel surface" });

    await expect.element(addButton).toBeInTheDocument();
    expect(menuListeners.size).toBe(1);
    expect(await pressModT()).toBe(true);
    await expect.element(page.getByRole("menu")).toBeVisible();

    await screen.rerender(tabs(false));
    expect(addButton.query()).toBeNull();
    expect(page.getByRole("menu").query()).toBeNull();
    expect(menuListeners.size).toBe(0);
    expect(await pressModT()).toBe(false);
    expect(page.getByRole("menu").query()).toBeNull();
  });
});

describe("preview file tab context menu", () => {
  it("[control:sync-fix-49834-menu] offers Keep open on preview file tabs and omits it on kept file tabs", async () => {
    const showContextMenu = vi.fn();
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentBootstraps: () => [],
      showContextMenu,
      onMenuAction: () => () => {},
      getClientSettings: async () => null,
    });
    const previewFile: RightPanelSurface = {
      id: "file:src/preview.ts",
      kind: "file",
      relativePath: "src/preview.ts",
      revealLine: null,
      revealRequestId: 1,
      tabMode: "preview",
    };
    const keptFile: RightPanelSurface = {
      id: "file:src/kept.ts",
      kind: "file",
      relativePath: "src/kept.ts",
      revealLine: null,
      revealRequestId: 2,
    };
    const onKeepFile = vi.fn();
    await using screen = await render(
      panel(previewFile, { surfaces: [previewFile, keptFile], onKeepFile }),
    );
    showContextMenu.mockResolvedValueOnce("keep-open");
    await act(async () => {
      screen
        .getByRole("button", { name: "preview.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(onKeepFile).toHaveBeenCalledWith("src/preview.ts");
    });
    const previewItems = showContextMenu.mock.calls[0]?.[0];
    expect(previewItems).toContainEqual({ id: "keep-open", label: "Keep open" });

    showContextMenu.mockResolvedValueOnce(null);
    await act(async () => {
      screen
        .getByRole("button", { name: "kept.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(showContextMenu).toHaveBeenCalledTimes(2);
    });
    const keptItems = showContextMenu.mock.calls[1]?.[0];
    expect(keptItems).not.toContainEqual(expect.objectContaining({ id: "keep-open" }));
  });
});
it("[control:sync-fix-53210] shows the add shortcut for an open panel and hides it while the menu is open", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using screen = await render(
    panel(DIFF_SURFACE, { open: true, keybindings: DEFAULT_RESOLVED_KEYBINDINGS }),
  );
  const add = screen.getByRole("button", { name: "Add panel surface" });
  await add.hover();
  const tooltip = () => document.querySelector('[data-slot="tooltip-popup"][data-open]');
  await vi.waitFor(() => expect(tooltip()?.textContent).toBe("Add panel surface (Ctrl+T)"));
  await add.click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  await vi.waitFor(() => expect(tooltip()).toBeNull());
});
