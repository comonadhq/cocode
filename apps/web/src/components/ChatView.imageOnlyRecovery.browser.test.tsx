import { scopeProjectRef } from "@cocode/client-runtime/environment";
import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ThreadLaunchError,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@cocode/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

it.each([
  { interruption: true, message: "Message may not have been sent" },
  { interruption: false, message: "Message not sent" },
])(
  "[control:image-recovery-draft] keeps the new composer text on launch failure ($message)",
  async ({ interruption, message }) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const outcome = interruption ? "interrupted" : "refused";
    const draftId = DraftId.make(`image-only-${outcome}-draft`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`image-only-${outcome}-thread`),
      });
    const finish = Promise.withResolvers<void>();
    const launch = vi.fn((input: OrchestrationV2ThreadLaunchInput) => {
      return Effect.promise(() => finish.promise).pipe(
        Effect.andThen(
          interruption
            ? Effect.interrupt
            : Effect.fail(
                new OrchestrationV2ThreadLaunchError({
                  commandId: input.commandId,
                  projectId: input.projectId,
                  message: "The provider refused to start this thread.",
                }),
              ),
        ),
      );
    });
    using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _screen = await render(<AppRoot router={router} />, {
      // AppRoot provides its own router.
      router: false,
    });
    using _upload = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
      Effect.succeed({ attachmentId: "uploaded-image", relativeUrl: "/upload", expiresAt: 1 }),
    );
    using _verifyUpload = answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({ relativeUrl: "/api/assets/token/shot.png", expiresAt: 1 }),
    );
    using _status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
    using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
      this: XMLHttpRequest,
    ) {
      queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
    });
    const editor = page.getByTestId("composer-editor");
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
    await editor.click();
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor.element().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }));
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    await page.getByRole("button", { name: "Submit message", exact: true }).click();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    expect(launch.mock.calls[0]?.[0].initialMessage?.attachments).toHaveLength(1);
    await userEvent.type(editor, "next draft");
    await using _reconnect = {
      [Symbol.asyncDispose]: async () => {
        if (!interruption) return;
        await runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
          environmentId: ENVIRONMENT_ID,
          enabled: true,
        });
      },
    };
    finish.resolve();
    if (interruption) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.setEnabled, {
        environmentId: ENVIRONMENT_ID,
        enabled: false,
      });
    }

    await vi.waitFor(() => expect(page.getByText(message, { exact: true }).query()).not.toBeNull());
    await expect.element(editor).toHaveTextContent("next draft");
    if (!interruption) {
      const recovery = page.getByRole("button", { name: "Open draft" });
      await vi.waitFor(() => expect(recovery.query()).not.toBeNull());
      await recovery.click();
      await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
      expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe("next draft");
    }
    expect(launch).toHaveBeenCalledOnce();
  },
);

it("[control:sync-fix-52600] a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await act(() => {
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await cdp().send("Input.insertText", { text: "/" });
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});
