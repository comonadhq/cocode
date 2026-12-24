import type { SubagentThreadTarget } from "@cocode/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import { StackActions, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { use } from "react";

import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { type ThreadInspectorTarget, useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

export function useOpenThreadFromPane(
  source: ScopedThreadRef,
  pane: {
    readonly isInspector: boolean;
    readonly openedFrom: NonNullable<ThreadInspectorTarget["openedFrom"]>;
  },
) {
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const closeInspectorSheet = use(InspectorSheetContext);
  const { isInspector, openedFrom } = pane;
  return ({ linked, ...thread }: SubagentThreadTarget, title: string | null = null) => {
    void Haptics.selectionAsync();
    if (linked !== undefined) {
      const openRead = (replace: boolean) =>
        openLinkedRead(thread, linked, title, { source, replace, openedFrom });
      if (closeInspectorSheet !== null) closeInspectorSheet(() => openRead(false));
      else openRead(!isInspector);
      return;
    }
    if (closeInspectorSheet !== null) {
      closeInspectorSheet(() => navigation.dispatch(StackActions.push("Thread", thread)));
      return;
    }
    if (openInspector(source, { type: "thread", ...thread, openedFrom })) return;
    const isLeafSheet = !isInspector;
    navigation.dispatch(
      isLeafSheet ? StackActions.replace("Thread", thread) : StackActions.push("Thread", thread),
    );
  };
}
