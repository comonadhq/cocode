import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId } from "@cocode/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const instances = [
  {
    status: "error",
    id: "codex-missing",
    enabled: true,
    installed: false,
    model: "Claude Opus 4.6",
  },
  {
    status: "disabled",
    id: "codex-disabled",
    enabled: false,
    installed: true,
    model: "Claude Opus 4.6",
  },
  { status: "warning", id: "codex", enabled: true, installed: false, model: "GPT-5.4" },
];

it.each(instances)(
  "[control:sync-startup-51386-web] resolves the first message when Codex reports $status",
  async ({ status, id, model }) => {
    const thread = threadWithHistory("thread-bootstrap-" + status, 0, {
      instanceId: ProviderInstanceId.make(id),
      model: "gpt-5.4",
    });
    using _environment = installFakeEnvironment([thread], {
      providers: [
        ...instances.map(({ id, enabled, installed, status }) => ({
          ...CODEX_PROVIDER,
          instanceId: id,
          enabled,
          installed,
          status,
          version: installed ? CODEX_PROVIDER.version : null,
          auth: { status: "unknown" },
        })),
        CLAUDE_PROVIDER,
      ],
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    await expect.element(page.getByRole("button", { name: model, exact: true })).toBeVisible();
    if (status === "warning") return;
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard("hello{Enter}");
    await vi.waitFor(() =>
      expect(
        dispatchedCommands().flatMap((command) =>
          command.type === "message.dispatch"
            ? [[command.text, command.modelSelection?.instanceId, command.modelSelection?.model]]
            : [],
        ),
      ).toEqual([["hello", CLAUDE_PROVIDER.instanceId, "claude-opus-4-6"]]),
    );
  },
);
