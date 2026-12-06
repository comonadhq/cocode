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
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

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
  await using _screen = await render(<AppRoot router={router} />, {
    // AppRoot provides its own router.
    router: false,
  });

  await vi.waitFor(() => expect(destinations[0]).toBe("/"));
});
