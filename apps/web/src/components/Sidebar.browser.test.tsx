import { isolatedComposerDrafts } from "../../test/isolatedComposerDrafts";
import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId } from "@cocode/contracts/baseSchemas";
import { useUiStateStore } from "../uiStateStore";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as primaryAuth from "~/environments/primary/auth";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  dispatchedCommands,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { isMacPlatform } from "@cocode/shared/keybindings";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { act, fakeTimers, render } from "../../test/render";

vi.mock(import("~/lib/storage"), (original) => isolatedComposerDrafts(original));
vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", async () => {
  const { DraftHeroHeadline } = await import("./chat/DraftHeroHeadline");
  return {
    ThreadRouteView: () => (
      <DraftHeroHeadline draftId={null} activeProjectRef={null} activeProjectTitle={null} />
    ),
  };
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function openProjectMenuApp() {
  const first = threadWithHistory("search-first", 1);
  const second = threadWithHistory("search-second", 1);
  await using resources = new AsyncDisposableStack();
  resources.use(
    installFakeEnvironment([first, second], {
      extraProjects: Array.from({ length: 300 }, (_, index) => {
        const title = `Fixture-${String(index).padStart(3, "0")}`;
        return { id: ProjectId.make(title), title };
      }),
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  resources.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${second.id}`] }),
  );
  await router.load();
  // AppRoot provides the router for this fixture.
  const screen = resources.use(await render(<AppRoot router={router} />, { router: false }));
  return { screen, app: resources.move() };
}

it("[control:sync-fix-51877] [control:sync-fix-53271] keeps the selected project and keyboard focus in a large filtered menu", async () => {
  const initial = useUiStateStore.getState().sidebarProjectScopeKeys;
  using _restore = {
    [Symbol.dispose]: () => useUiStateStore.getState().setSidebarProjectScopeKeys(initial),
  };
  useUiStateStore.getState().setSidebarProjectScopeKeys([]);
  const { screen, app } = await openProjectMenuApp();
  await using _app = app;
  const button = screen.getByRole("combobox", { name: "Projects", exact: true });
  await button.click();
  const search = page.getByPlaceholder("Search projects...");
  await expect.element(search).toHaveFocus();
  const choices = page.getByRole("option");
  await vi.waitFor(() => expect(choices.elements().length).toBeGreaterThan(3));
  const openCount = choices.elements().length;
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => {
    const active = search.element().getAttribute("aria-activedescendant");
    expect(document.getElementById(active ?? "")?.getAttribute("role")).toBe("option");
  });
  await userEvent.fill(search, "Fixture-285");
  await expect.element(choices).toHaveLength(1);
  await userEvent.keyboard("{Enter}");
  const selected = screen.getByRole("combobox", { name: "Projects: Fixture-285" });
  await expect.element(selected).toBeVisible();
  await selected.click();
  await expect.element(search).toHaveFocus();
  await expect.element(page.getByRole("option", { name: /Fixture-285/ })).toBeVisible();
  await userEvent.fill(search, "Fixture-017");
  await expect.element(choices).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await expect.element(selected).toHaveFocus();
  const draftButton = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
  if (!draftButton) throw new Error("No draft project selector");
  await userEvent.click(draftButton);
  const draftSearch = page.getByPlaceholder("Search projects...");
  await expect.element(draftSearch).toHaveFocus();
  await vi.waitFor(() => expect(choices.elements().length).toBeGreaterThan(3));
  const draftCount = choices.elements().length;
  await userEvent.fill(draftSearch, "Fixture-076");
  await expect.element(choices).toHaveLength(1);
  await expect.element(page.getByRole("option", { name: /Fixture-076/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("combobox", { name: "Choose a project" })).toHaveFocus();
  await expect.element(selected).toBeVisible();
  expect(openCount).toBeLessThan(40);
  expect(draftCount).toBeLessThan(40);
});

vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@cocode/shared/keybindings");
  return {
    ...(await original()),
    primaryServerKeybindingsAtom: Atom.make(
      compileResolvedKeybindingsConfig([{ key: "mod+1", command: "thread.jump.1" }]),
    ),
  };
});
it("[control:sync-fix-51628-view] keeps rows without jump hints idle while the modifier is held", async () => {
  const { app, screen } = await openProjectMenuApp();
  await using _app = app;
  const firstThread = screen.getByText("Thread search-first").first();
  await expect.element(firstThread).toBeVisible();
  await expect.element(screen.getByText("Thread search-second").first()).toBeVisible();
  const renders = vi.mocked(SortableThreadRow).mock.calls;
  const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  using _clock = fakeTimers();
  const dispatchModifier = (type: "keydown" | "keyup") =>
    act(() => {
      firstThread.element().dispatchEvent(
        new KeyboardEvent(type, {
          key: modifier,
          bubbles: true,
          ctrlKey: type === "keydown" && modifier === "Control",
          metaKey: type === "keydown" && modifier === "Meta",
        }),
      );
    });
  const start = renders.length;
  await dispatchModifier("keydown");
  try {
    await act(() => vi.advanceTimersByTime(199));
    expect(renders.slice(start)).toHaveLength(0);
    await act(() => vi.advanceTimersByTime(1));
    expect(renders.slice(start).filter(([props]) => props.jumpLabel !== null)).toHaveLength(1);
    expect(renders.slice(start)).toHaveLength(1);
    expect(screen.container.querySelectorAll("[data-jump-hint]")).toHaveLength(1);
  } finally {
    await dispatchModifier("keyup");
  }
  expect(screen.container.querySelectorAll("[data-jump-hint]")).toHaveLength(0);
});

it("[control:sync-fix-53972] cancels a settle sweep when it leaves the sidebar", async () => {
  const { app, screen } = await openProjectMenuApp();
  await using _app = app;
  const controls = screen.getByRole("button", { name: "Settle thread", exact: true });
  await expect.element(controls).toHaveLength(2);
  const button = controls.first().element();
  const start = button.getBoundingClientRect();
  const row = button.closest("[data-sidebar-row]");
  if (!row) throw new Error("Missing sidebar row");
  const outside = row.getBoundingClientRect().right + 400;
  const pointer = (type: string, x: number, buttons: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      button: 0,
      buttons,
      clientX: x,
      clientY: start.y + 4,
    });
  const settled = () =>
    Array.from(row.querySelectorAll('[role="status"]'), (badge) => badge.textContent);
  await act(() => {
    button.dispatchEvent(pointer("pointerdown", start.x + 4, 1));
    document.dispatchEvent(pointer("pointermove", start.x - 20, 1));
  });
  expect(settled()).toContain("Settle");
  await act(() => {
    document.dispatchEvent(pointer("pointermove", outside, 1));
  });
  const pending = settled();
  await act(() => {
    document.dispatchEvent(pointer("pointerup", outside, 0));
  });
  expect(pending).not.toContain("Settle");
  expect(dispatchedCommands().map((command) => command.type)).not.toContain("thread.settle");
});
