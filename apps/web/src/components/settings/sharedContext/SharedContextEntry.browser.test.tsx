import type { SharedContextAccount } from "@cocode/client-runtime/relay";
import { RegistryContext } from "@effect/atom-react";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { routeTree } from "../../../routeTree.gen";

vi.mock("../../../routes/__root", async () => {
  const { Outlet, createRootRoute } = await import("@tanstack/react-router");
  const { SidebarProvider } = await import("../../ui/sidebar");
  return {
    Route: createRootRoute({
      beforeLoad: () => ({ authGateState: { status: "hosted-static" } }),
      component: () => (
        <SidebarProvider defaultOpen>
          <Outlet />
        </SidebarProvider>
      ),
    }),
  };
});

vi.mock(import("../../../cloud/sharedContextState"), async (importOriginal) => {
  const actual = await importOriginal();
  const Effect = await import("effect/Effect");
  const { Atom } = await import("effect/reactivity");
  const baseLoading = {
    kind: "loading" as const,
    session: { accountId: "account-1", readClerkToken: () => Effect.succeed(null) },
    sessionKey: "account-1-session",
    partition: { relayOrigin: "https://relay.example.test", sessionEpoch: 1 },
    pending: false,
  };
  const loadingOverview = Atom.make<SharedContextAccount.SharedContextAccountOverview>(baseLoading);
  const loadingPage = Atom.make<SharedContextAccount.SharedContextPageView>(baseLoading);
  return {
    ...actual,
    sharedContextAccount: {
      ...actual.sharedContextAccount,
      accountAtom: loadingOverview,
      pageAtom: () => loadingPage,
      revalidate: () => undefined,
    },
  };
});

const backdropStates = () =>
  Array.from(document.querySelectorAll('[data-slot="dialog-backdrop"]'), (backdrop) =>
    backdrop.hasAttribute("data-closed") ? "closed" : "open",
  );

function pressedAtCentreOf(target: Element) {
  target.scrollIntoView({ block: "nearest" });
  const box = target.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (hit !== null && target.contains(hit)) return target.textContent;
  return hit?.closest("[data-slot]")?.getAttribute("data-slot") ?? hit?.tagName ?? "nothing";
}

const entries = [
  { from: "Environments", path: "/settings/connections" },
  { from: "a machine's Providers", path: "/settings/providers?machine=remote-mac" },
];

const preloadRouteChunks = (path: string) =>
  createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) }).load();

await Promise.all(
  [...entries.map(({ path }) => path), "/settings/shared-context"].map(preloadRouteChunks),
);

it.each(entries)(
  "[control:sc-entry-sidebar-clickable] pressing the Shared context sidebar item from $from leaves Settings clickable",
  async ({ path }) => {
    await page.viewport(1280, 800);
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [path] }),
      disableGlobalCatchBoundary: true,
    });
    await router.load();
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <RouterProvider router={router} />
      </RegistryContext.Provider>,
      // The RouterProvider above already mounts the real route tree.
      { router: false },
    );
    const sections = page.getByRole("navigation", { name: "Settings sections" });
    const general = sections.getByRole("button", { name: "General", exact: true });
    await expect.element(general).toBeVisible();
    const pressResolved = new Promise<void>((resolve) => {
      const unsubscribe = router.subscribe("onResolved", () => {
        unsubscribe();
        resolve();
      });
    });

    await userEvent.click(sections.getByRole("button", { name: "Shared context", exact: true }));
    await pressResolved;

    await expect
      .element(
        page
          .getByRole("region", { name: "Settings content" })
          .getByRole("heading", { name: "Shared context", exact: true }),
      )
      .toBeVisible();
    await vi.waitFor(() => expect(router.state.location.hash).toBe(""));
    await vi.waitFor(() => expect(backdropStates()).toEqual(["open"]));
    expect(pressedAtCentreOf(general.element())).toBe("General");
  },
);
