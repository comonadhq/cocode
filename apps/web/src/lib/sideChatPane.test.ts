import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { selectThreadRightPanelState } from "../rightPanelStore";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { openSideThread, resolveThreadOpenRoute } from "./sideChatPane";

const environmentId = EnvironmentId.make("environment:test");
const mainRef = scopeThreadRef(environmentId, ThreadId.make("main"));
const sideChatRef = scopeThreadRef(environmentId, ThreadId.make("side-chat"));

it("routes a side chat to its parent with the side chat tab active", () => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  const route = resolveThreadOpenRoute(
    sideChatRef,
    {
      lineage: {
        rootThreadId: mainRef.threadId,
        parentThreadId: mainRef.threadId,
        relationshipToParent: "fork",
        sideChat: true,
      },
    },
    false,
  );

  expect(route).toEqual(mainRef);
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, mainRef)?.id,
  ).toBe("thread:side-chat");
  expect(
    resolveThreadOpenRoute(
      mainRef,
      {
        lineage: {
          rootThreadId: mainRef.threadId,
          parentThreadId: null,
          relationshipToParent: null,
        },
      },
      false,
    ),
  ).toBe(mainRef);
});

it("[control:sync-panel-routing] opens a side thread beside the thread the click was in, or in its place", () => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  const navigated: unknown[] = [];
  const open = (
    input: Pick<Parameters<typeof openSideThread>[0], "threadRef" | "panelRef" | "intent">,
  ) => openSideThread({ ...input, navigate: (ref) => void navigated.push(ref) });
  const surfaces = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, mainRef).surfaces;

  expect(open({ threadRef: sideChatRef, panelRef: mainRef, intent: "primary" })).toBe("panel");
  expect(surfaces().map((surface) => surface.id)).toEqual(["thread:side-chat"]);
  expect(navigated).toEqual([]);

  expect(open({ threadRef: sideChatRef, panelRef: mainRef, intent: "alternate" })).toBe("main");
  expect(navigated).toEqual([sideChatRef]);

  // No panel shows a thread beside itself, of another environment, or where there is none.
  const elsewhere = scopeThreadRef(EnvironmentId.make("environment:other"), sideChatRef.threadId);
  expect(open({ threadRef: mainRef, panelRef: mainRef, intent: "panel" })).toBe("main");
  expect(open({ threadRef: elsewhere, panelRef: mainRef, intent: "panel" })).toBe("main");
  expect(open({ threadRef: sideChatRef, panelRef: null, intent: "panel" })).toBe("main");
  expect(navigated).toEqual([sideChatRef, mainRef, elsewhere, sideChatRef]);
  expect(surfaces()).toHaveLength(1);

  const preferences = getClientSettings();
  using _preferences = { [Symbol.dispose]: () => __setClientSettingsForTests(preferences) };
  __setClientSettingsForTests({ ...preferences, sideThreadOpenTarget: "main" });
  const child = scopeThreadRef(environmentId, ThreadId.make("subagent"));
  expect(open({ threadRef: child, panelRef: mainRef, intent: "primary" })).toBe("main");
  expect(navigated.at(-1)).toEqual(child);
  expect(open({ threadRef: child, panelRef: mainRef, intent: "alternate" })).toBe("panel");
  expect(surfaces().map((surface) => surface.id)).toEqual(["thread:side-chat", "thread:subagent"]);
});
