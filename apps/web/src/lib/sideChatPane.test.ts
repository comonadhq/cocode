import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";

import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { resolveThreadOpenRoute } from "./sideChatPane";

const environmentId = EnvironmentId.make("environment:test");
const mainRef = scopeThreadRef(environmentId, ThreadId.make("main"));
const sideChatRef = scopeThreadRef(environmentId, ThreadId.make("side-chat"));

it("routes a side chat to its parent with the side chat tab active", () => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  const route = resolveThreadOpenRoute(sideChatRef, {
    lineage: {
      rootThreadId: mainRef.threadId,
      parentThreadId: mainRef.threadId,
      relationshipToParent: "fork",
      sideChat: true,
    },
  });

  expect(route).toEqual(mainRef);
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, mainRef)?.id,
  ).toBe("side-chat:side-chat");
  expect(
    resolveThreadOpenRoute(mainRef, {
      lineage: {
        rootThreadId: mainRef.threadId,
        parentThreadId: null,
        relationshipToParent: null,
      },
    }),
  ).toBe(mainRef);
});
