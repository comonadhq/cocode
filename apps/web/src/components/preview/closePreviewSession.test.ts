import type { PreviewCloseInput, PreviewSessionSnapshot, ScopedThreadRef } from "@cocode/contracts";
import { scopedThreadKey } from "@cocode/client-runtime/environment";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "~/previewStateStore";

import { useClosedViewStore } from "~/closedViewStore";
import { useRightPanelStore } from "~/rightPanelStore";
import * as previewRuntime from "~/browser/previewRuntime";

import { startAgentOpenedPreviews } from "./agentOpenedPreviews";
import { closePreviewSession } from "./closePreviewSession";

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: {
    _tag: "Success",
    url: "http://localhost:3000/",
    title: "Local app",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-18T19:00:00.000Z",
};

beforeEach(() => {
  resetPreviewStateForTests();
  useClosedViewStore.setState({ entries: [] });
});

describe("closePreviewSession", () => {
  it("suppresses stale server snapshots while the close is in flight", async () => {
    applyPreviewServerSnapshot(threadRef, snapshot);
    let finishClose: (() => void) | undefined;
    const closePreview = vi.fn(
      (_input: PreviewCloseInput) =>
        new Promise<ReturnType<typeof AsyncResult.success<void>>>((resolve) => {
          finishClose = () => resolve(AsyncResult.success(undefined));
        }),
    );

    const closing = closePreviewSession({
      closePreview: ({ input }) => closePreview(input),
      snapshot,
      tabId: snapshot.tabId,
      threadRef,
    });

    expect(useClosedViewStore.getState().entries).toEqual([]);
    expect(readThreadPreviewState(threadRef).sessions).toEqual({});
    applyPreviewServerSnapshot(threadRef, snapshot);
    expect(readThreadPreviewState(threadRef).sessions).toEqual({});

    finishClose?.();
    await closing;
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "browser", threadRef, snapshot },
    ]);
    expect(closePreview).toHaveBeenCalledWith({ threadId: "thread-1", tabId: "tab-1" });
  });

  it.each([true, false])(
    "[control:sync-fix-50478] hides a closing desktop tab until the server responds (success %s)",
    async (success) => {
      using _native = vi.spyOn(previewRuntime, "rendersServerTabNatively").mockReturnValue(true);
      useRightPanelStore.setState({ byThreadKey: {} });
      const stopFollowing = startAgentOpenedPreviews();
      const serverTab = (tabId: string): PreviewSessionSnapshot => ({
        ...snapshot,
        tabId,
        runtime: "server",
      });
      const browserTabs = () =>
        useRightPanelStore
          .getState()
          .byThreadKey[scopedThreadKey(threadRef)]?.surfaces.map((surface) => surface.id);
      try {
        applyPreviewServerSnapshot(threadRef, serverTab("tab-1"));
        applyPreviewServerSnapshot(threadRef, serverTab("tab-2"));
        expect(browserTabs()).toEqual(["browser:tab-1", "browser:tab-2"]);

        const pending = Promise.withResolvers<void>();
        useRightPanelStore.getState().closeSurfaces(threadRef, ["browser:tab-1"]);
        const closing = closePreviewSession({
          closePreview: async () => {
            await pending.promise;
            return success
              ? AsyncResult.success(undefined)
              : AsyncResult.failure(Cause.fail("busy"));
          },
          snapshot: serverTab("tab-1"),
          tabId: "tab-1",
          threadRef,
        });
        expect(browserTabs()).toEqual(["browser:tab-2"]);

        expect(readThreadPreviewState(threadRef).sessions["tab-1"]).toEqual(serverTab("tab-1"));
        applyPreviewServerSnapshot(threadRef, {
          ...serverTab("tab-2"),
          updatedAt: "2026-06-18T19:00:01.000Z",
        });
        expect(browserTabs()).toEqual(["browser:tab-2"]);

        pending.resolve();
        const result = await closing;
        expect(result._tag).toBe(success ? "Success" : "Failure");
        expect(browserTabs()).toEqual(
          success ? ["browser:tab-2"] : ["browser:tab-2", "browser:tab-1"],
        );
        expect(readThreadPreviewState(threadRef).sessions["tab-1"]).toEqual(
          success ? undefined : serverTab("tab-1"),
        );
      } finally {
        stopFollowing();
      }
    },
  );
});
