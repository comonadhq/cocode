import {
  ConnectionOnboarding,
  EnvironmentRegistry,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { ClientCapabilities, PlatformConnectionSource } from "@cocode/client-runtime/platform";
import { Discovery as RelayEnvironmentDiscovery } from "@cocode/client-runtime/relay";
import * as ClientState from "@cocode/client-runtime/state/client-state";
import { PullRequestDiffLoader } from "@cocode/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@cocode/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@cocode/client-runtime/state/threads";
import { ProjectId, type ThreadId } from "@cocode/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellStreamItem,
} from "@cocode/contracts/orchestrationV2";
import { WS_METHODS } from "@cocode/contracts/rpc";
import type { ServerConfig, ServerConfigStreamEvent } from "@cocode/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import * as RemoteEnvironmentAuthorization from "../../../../packages/client-runtime/src/authorization/service.ts";
import * as ConnectionDriver from "../../../../packages/client-runtime/src/connection/driver.ts";
import * as ConnectionResolver from "../../../../packages/client-runtime/src/connection/resolver.ts";
import * as RpcSession from "../../../../packages/client-runtime/src/rpc/session.ts";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import * as ConnectionPlatform from "~/connection/platform";
import {
  WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS,
  connectionAtomRuntime,
} from "~/connection/runtime";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as BackgroundActivityReporter from "~/lib/backgroundActivityReporter";
import * as Runtime from "~/lib/runtime";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { canMoveThreadWorkspaceAtom } from "~/state/threadWorkspace";
import {
  ENVIRONMENT_ID,
  answerRpc,
  fakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { FIRST_MOVED_ROW_PRESS_MS, sidebarClock } from "../../test/sidebarClock";
import { makeThreadFixture } from "../test-fixtures";
import { SidebarSearchResultRow } from "./sidebar/SidebarThreadRow";

const withThreadWorkspaceMoves = (config: ServerConfig): ServerConfig => ({
  ...config,
  environment: {
    ...config.environment,
    capabilities: {
      ...config.environment.capabilities,
      threadWorkspaceMoves: true,
    },
  },
});

const patchConfigEvent = (event: ServerConfigStreamEvent): ServerConfigStreamEvent =>
  event.type === "snapshot" ? { ...event, config: withThreadWorkspaceMoves(event.config) } : event;

const markSettledThread = (
  settledId: ThreadId,
  item: OrchestrationV2ShellStreamItem,
): OrchestrationV2ShellStreamItem =>
  item.kind === "snapshot"
    ? {
        ...item,
        snapshot: {
          ...item.snapshot,
          threads: item.snapshot.threads.map((thread) =>
            thread.id === settledId
              ? { ...thread, settledOverride: "settled", settledAt: thread.createdAt }
              : thread,
          ),
        },
      }
    : item;

function buildFakeConnectionLayer(settledId: ThreadId) {
  let installedShellOverride: Disposable | null = null;
  const driver: ConnectionDriver.ConnectionDriver["Service"] = {
    ...fakeDriver,
    preflight: () => Effect.succeed<ConnectionDriver.RoutePreflight>("ready"),
    connect: (entry: ConnectionCatalogEntry) =>
      fakeDriver.connect(entry).pipe(
        Effect.map((lease) => {
          if (installedShellOverride === null) {
            const rawSubscribeShell =
              lease.session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell];
            installedShellOverride = answerRpc(
              ORCHESTRATION_V2_WS_METHODS.subscribeShell,
              (input: never) =>
                rawSubscribeShell(input).pipe(
                  Stream.map((item) => markSettledThread(settledId, item)),
                ),
            );
          }
          return {
            ...lease,
            session: {
              ...lease.session,
              initialConfig: lease.session.initialConfig.pipe(Effect.map(withThreadWorkspaceMoves)),
              subscribeServerConfig: () =>
                lease.session.subscribeServerConfig().pipe(Stream.map(patchConfigEvent)),
            },
          };
        }),
      ),
  };

  const layerDriver = Layer.succeed(ConnectionDriver.ConnectionDriver, driver);
  const layerRegistry = EnvironmentRegistry.layer.pipe(Layer.provide(layerDriver));
  const layerOnboarding = ConnectionOnboarding.layer.pipe(Layer.provide(layerRegistry));
  const layerDiscovery = Layer.effect(
    RelayEnvironmentDiscovery.RelayEnvironmentDiscovery,
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      return yield* RelayEnvironmentDiscovery.make({
        readRelayGeneration: registry.relayGeneration,
      });
    }),
  ).pipe(Layer.provide(layerRegistry));
  const layerConnectionServices = Layer.mergeAll(
    layerRegistry,
    layerDiscovery,
    layerOnboarding,
    ConnectionResolver.layer,
  );
  const layerStartup = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const platformSource = yield* PlatformConnectionSource.PlatformConnectionSource;
      yield* registry.start;
      yield* platformSource.registrations.pipe(
        Stream.runForEach((registrations) => registry.reconcilePlatform(registrations)),
        Effect.forkScoped,
      );
    }),
  ).pipe(
    Layer.provideMerge(layerConnectionServices),
    Layer.provideMerge(
      Layer.succeed(RpcSession.ServerConfigSubscription, WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS),
    ),
    Layer.provideMerge(RemoteEnvironmentAuthorization.layerWithOptions({})),
  );
  const layerSnapshotLoader = Layer.mergeAll(
    BoundedThreadSnapshotLoader.layer,
    ShellSnapshotLoader.layer,
    ThreadHistoryController.layer,
    PullRequestDiffLoader.layer,
    Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
  );
  const layerProvidedConnectionPlatform = ConnectionPlatform.layer.pipe(
    Layer.provide(Runtime.layer),
  );
  const layerProvidedClientConnection = ClientState.layer().pipe(
    Layer.provideMerge(layerSnapshotLoader),
    Layer.provideMerge(layerStartup),
    Layer.provideMerge(
      Layer.mergeAll(
        Runtime.layer,
        layerProvidedConnectionPlatform,
        BackgroundActivityReporter.layerObserver,
      ),
    ),
  );
  const layer = BackgroundActivityReporter.layer.pipe(
    Layer.provideMerge(layerProvidedClientConnection),
  );

  return {
    layer,
    [Symbol.dispose]: () => {
      installedShellOverride?.[Symbol.dispose]();
      installedShellOverride = null;
    },
  };
}

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 2,
    pointerType: "pen",
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });

it("[control:sync-drop-53170] confirms project drops and keeps the title when dragging a collapsed Settled search result", async () => {
  window.localStorage.clear();
  using _clearStorage = { [Symbol.dispose]: () => window.localStorage.clear() };
  await page.viewport(1400, 900);
  const thread = threadWithHistory("folder-move", 1);
  const settled = threadWithHistory("search-target", 1);
  const projectId = ProjectId.make("other");
  using fakeLayer = buildFakeConnectionLayer(settled.id);
  using _layerSpy = vi
    .spyOn(connectionAtomRuntime.layer, "read")
    .mockReturnValue(fakeLayer.layer as never);
  appAtomRegistry.refresh(connectionAtomRuntime.layer);
  using _restoreLayer = {
    [Symbol.dispose]: () => {
      _layerSpy[Symbol.dispose]();
      appAtomRegistry.refresh(connectionAtomRuntime.layer);
    },
  };
  using _environment = installFakeEnvironment([thread, settled], {
    extraProjects: [{ id: projectId, title: "Destination" }],
  });
  const move = vi.fn(() => Effect.succeed({ projectId, cwd: "/workspace/Destination" }));
  using _rpc = answerRpc(WS_METHODS.threadsMoveWorkspace, move);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  using clock = sidebarClock();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  const row = page.getByTestId("sidebar-row-card");
  const projects = page.getByLabelText("Projects", { exact: true });
  await expect.element(row).toBeVisible();
  await expect.element(projects).toBeVisible();
  using _release = {
    [Symbol.dispose]: () => document.dispatchEvent(pointer("pointercancel", 0, 0)),
  };
  const drop = async () => {
    await expect
      .element(row.getByRole("button", { name: "Settle thread", exact: true }))
      .toBeInTheDocument();
    await vi.waitFor(() => {
      expect(appAtomRegistry.get(canMoveThreadWorkspaceAtom(ENVIRONMENT_ID))).toBe(true);
      const from = row.element().getBoundingClientRect();
      expect(row.element().contains(document.elementFromPoint(from.x + 10, from.y + 10))).toBe(
        true,
      );
      const trigger = projects.element().getBoundingClientRect();
      const hit = document.elementFromPoint(
        trigger.x + trigger.width / 2,
        trigger.y + trigger.height / 2,
      );
      expect(projects.element().contains(hit)).toBe(true);
    });
    const from = row.element().getBoundingClientRect();
    const trigger = projects.element().getBoundingClientRect();
    const folder = page.getByText("Destination", { exact: true });
    await act(() => {
      clock.advance(FIRST_MOVED_ROW_PRESS_MS);
      const press = pointer("pointerdown", from.x + 10, from.y + 10);
      expect(row.element().dispatchEvent(press)).toBe(true);
      flushSync(() => {
        document.dispatchEvent(
          pointer("pointermove", trigger.x + trigger.width / 2, trigger.y + trigger.height / 2),
        );
        document.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 1,
            pointerType: "mouse",
            buttons: 0,
            bubbles: true,
          }),
        );
      });
      expect(folder.element()).toBeVisible();
      flushSync(() => {
        document.dispatchEvent(
          pointer("pointermove", trigger.left - trigger.width, trigger.bottom - 5),
        );
      });
      expect(folder.query()?.textContent).toBe("Destination");
      const to = folder.element().getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", to.x + 5, to.y + 5));
      document.dispatchEvent(pointer("pointerup", to.x + 5, to.y + 5));
    });
    const picker = page.getByRole("dialog", { name: "Move to project…" });
    await expect.element(picker).toBeVisible();
    await expect.element(picker.getByRole("option", { name: /Destination/ })).toBeVisible();
    expect(picker.getByRole("option").first().element().textContent).toContain("Destination");
  };
  await drop();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(move).not.toHaveBeenCalled();
  await drop();
  await page.getByRole("option", { name: /Destination/ }).click();
  await vi.waitFor(() =>
    expect(move).toHaveBeenCalledExactlyOnceWith(
      {
        threadId: thread.id,
        target: { type: "project", projectId },
      },
      ENVIRONMENT_ID,
    ),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  await userEvent.fill(page.getByRole("combobox", { name: "Search threads" }), "search-target");
  const result = page.getByRole("option", { name: /Thread search-target/ });
  await expect.element(result).toBeVisible();
  const bounds = result.element().getBoundingClientRect();
  await act(() => {
    result.element().dispatchEvent(pointer("pointerdown", bounds.x + 10, bounds.y + 10));
    document.dispatchEvent(pointer("pointermove", -100, 100));
  });
  await vi.waitFor(() => {
    expect(
      document.querySelector('body > div[aria-hidden="true"].pointer-events-none')?.textContent,
    ).toBe(settled.title);
  });
});

it("keeps focus in the search box when a click picks a search result", async () => {
  const onSelect = vi.fn();
  await using screen = await render(
    <>
      <input aria-label="Search threads" />
      <ul role="listbox">
        <SidebarSearchResultRow
          isSettled={false}
          thread={makeThreadFixture({ title: "Invoice export" })}
          project={null}
          projectDisplayName={null}
          environmentLabel={null}
          environmentMachine="server"
          providerEntryByInstanceId={new Map()}
          isHighlighted={false}
          isRouteActive={false}
          scrollIntoView={false}
          resultId="result-0"
          resultIndex={0}
          searchMatch={null}
          searchQuery="invoice"
          onHighlight={() => {}}
          onSelect={onSelect}
          onContextMenu={() => {}}
          onFileDropThreads={() => {}}
        />
      </ul>
    </>,
  );
  const search = screen.getByRole("textbox", { name: "Search threads" });
  await userEvent.click(search);
  await userEvent.click(screen.getByRole("option"));
  expect(onSelect).toHaveBeenCalledOnce();
  // A focused result would take focus from the search box, and its recovery scrolls the list.
  await expect.element(search).toHaveFocus();
});
