import {
  ManagedRelay,
  createManagedRelaySession,
  managedRelaySessionAtom,
} from "@cocode/client-runtime/relay";
import type { DesktopBridge } from "@cocode/contracts/ipc";
import { type ClientSettings, DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { RegistryContext } from "@effect/atom-react";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay.example.test");

let storedClientSettings: ClientSettings = {
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
};

Object.defineProperty(window, "desktopBridge", {
  configurable: true,
  writable: true,
  value: {
    getAppBranding: () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => null,
    getPreferredSystemLanguages: () => [],
    getWindowZoomFactor: () => 1,
    getClientPlatform: () => "darwin",
    getClientSettings: async () => storedClientSettings,
    setClientSettings: async (next: ClientSettings) => {
      storedClientSettings = next;
    },
    onMenuAction: () => () => undefined,
    onTrackpadScrollBegin: () => () => undefined,
    onTrackpadScrollEnd: () => () => undefined,
    onNotificationBadgeClear: () => () => undefined,
    onWindowFullscreenStateChange: () => () => undefined,
    onSshPasswordPrompt: () => () => undefined,
  } as unknown as DesktopBridge,
});

const [
  { render },
  { AuthProvider },
  { environmentCatalog },
  { connectionAtomRuntime },
  { runtime },
  { routeTree },
  { appAtomRegistry },
  { relayEnvironmentDiscovery },
] = await Promise.all([
  import("../../../../test/render"),
  import("../../../auth/AuthProvider"),
  import("../../../connection/catalog"),
  import("../../../connection/runtime"),
  import("../../../lib/runtime"),
  import("../../../routeTree.gen"),
  import("../../../rpc/atomRegistry"),
  import("../../../state/relay"),
]);

const realRelay = await runtime.runPromise(ManagedRelay.ManagedRelayClient);

const userToken = (sub: string) => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({ sub, role: "authenticated", aud: "authenticated" })}.c2lnbmF0dXJl`;
};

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

function setup() {
  const stack = new DisposableStack();
  const skip = { skipInitialRun: true } as const;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(connectionAtomRuntime, AsyncResult.success(Context.empty()) as never, skip),
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map() }),
        skip,
      ),
      Atom.initialValue(environmentCatalog.networkStatusAtom, AsyncResult.success("online"), skip),
      Atom.initialValue(
        relayEnvironmentDiscovery.stateAtom,
        AsyncResult.success({
          environments: new Map(),
          listed: true,
          refreshing: false,
          offline: false,
          error: Option.none(),
        }),
        skip,
      ),
    ],
  });
  stack.defer(() => registry.dispose());
  stack.use(vi.spyOn(realRelay, "sharedContextQuery").mockReturnValue(Effect.never));
  stack.use(
    vi.spyOn(realRelay, "listEnvironments").mockReturnValue(Effect.succeed({ environments: [] })),
  );
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) => registry.set(atom, value)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => registry.update(atom, f)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => registry.refresh(atom)),
  );
  stack.use(
    vi
      .spyOn(appAtomRegistry, "subscribe")
      .mockImplementation((atom, listener, options) => registry.subscribe(atom, listener, options)),
  );
  stack.use(vi.spyOn(appAtomRegistry, "mount").mockImplementation((atom) => registry.mount(atom)));
  registry.set(
    managedRelaySessionAtom,
    createManagedRelaySession({
      accountId: "account-1",
      readClerkToken: async () => userToken("account-1"),
    }),
  );
  return { registry, [Symbol.dispose]: () => stack.dispose() };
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
    using fixture = setup();
    await page.viewport(1280, 800);
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [path] }),
      disableGlobalCatchBoundary: true,
    });
    await router.load();
    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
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
