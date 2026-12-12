import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "~/composerDraftStore";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { closeThreadPopout, openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  hasThreadSubscriber,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("[control:sync-window-stream] keeps one live chat in its own window and releases it after the main route moves on", async () => {
  const first = threadWithHistory("popout", 1);
  const other = threadWithHistory("other", 1);
  const ref = scopeThreadRef(ENVIRONMENT_ID, first.id);
  using _environment = installFakeEnvironment([first, other], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    threadPopoutWindowsEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const history = createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] });
  const router = getRouter(history);
  await router.load();
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot provides its own router.
    router: false,
  });
  await expect.element(screen.getByText(`Answer 0 for ${first.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(ref),
  };
  await act(() => useComposerDraftStore.getState().setPrompt(ref, prompt));
  expect(await openThreadPopout(ref)).toBe(true);
  const child = threadPopoutWindow(ref);
  if (!child) throw new Error("Missing thread window");
  await expect.element(screen.getByRole("button", { name: "Bring back here" })).toBeVisible();
  await vi.waitFor(() => {
    expect(child.document.body.textContent).toContain(`Answer 0 for ${first.id}.`);
    expect(document.querySelector('[data-testid="composer-editor"]')).toBeNull();
  });
  const send = await vi.waitFor(() => {
    const button = child.document.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!button || button.disabled) throw new Error("The thread has no active Send button");
    return button;
  });
  await act(() => send.click());
  await vi.waitFor(() =>
    expect(
      [document, child.document].some((page) =>
        page.body.textContent?.includes("Side chat not started"),
      ),
    ).toBe(true),
  );
  expect(dispatchedCommands().map((command) => command.type)).not.toContain("message.dispatch");
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(prompt);
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: other.id },
  });
  await expect.element(screen.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  await act(() => useRightPanelStore.getState().open(ref, "diff"));
  await vi.waitFor(() => {
    expect(child.document.querySelector("[data-active-tab='true']")?.textContent).toContain("Diff");
    expect(child.document.querySelectorAll('[data-testid="composer-editor"]')).toHaveLength(1);
    expect(hasThreadSubscriber(first.id)).toBe(true);
  });
  await act(() => closeThreadPopout(ref));
  await vi.waitFor(() => expect(hasThreadSubscriber(first.id)).toBe(false));
  expect(hasThreadSubscriber(other.id)).toBe(true);
  expect(history.location.pathname).toBe(`/${ENVIRONMENT_ID}/${other.id}`);
});
