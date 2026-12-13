import { ThreadId } from "@cocode/contracts";
import { page } from "vite-plus/test/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render, type RenderOptions } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const options: RenderOptions = {
  // AppRoot provides its own router.
  router: false,
};

it("[control:post-140-missing-thread] goes Home when the only thread in an environment was deleted", async () => {
  const thread = threadWithHistory("deleted-thread", 1);
  using _environment = installFakeEnvironment([{ ...thread, deleted: true }]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const deletedPath = `/${ENVIRONMENT_ID}/${thread.id}`;
  const history = createMemoryHistory({ initialEntries: [deletedPath] });
  const router = getRouter(history);
  await router.load();
  const destinations: string[] = [];
  using _subscription = {
    [Symbol.dispose]: history.subscribe(({ location }) => {
      if (location.pathname !== deletedPath) destinations.push(location.pathname);
    }),
  };
  await using _screen = await render(<AppRoot router={router} />, options);

  await vi.waitFor(() => expect(destinations[0]).toBe("/"));
});

it("[control:sync-fix-49993-view] a delegated thread names its source by the environment's current name in both places", async () => {
  const delegated: FakeThread = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "CoCode · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  };
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, options);

  await expect.element(page.getByText(`Answer 0 for ${delegated.id}.`)).toBeVisible();
  await vi.waitFor(() => expect(document.body.innerText).toContain("Parent on Render scenarios"));
  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect.element(page.getByText(/^From /)).toHaveTextContent("From Render scenarios");
});
