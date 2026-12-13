import { useAtomMount } from "@effect/atom-react";
import { scopedThreadKey } from "@cocode/client-runtime/environment";
import { parseThreadKey, threadKey } from "@cocode/client-runtime/state/entities";
import { threadWokeAt } from "@cocode/client-runtime/state/thread-settled";
import { createThreadVisitTracker } from "@cocode/client-runtime/state/thread-visits";
import { type ScopedThreadRef } from "@cocode/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { useThreadHtmlPreviewTheme } from "../../hooks/useHtmlRenderTheme";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useUiStateStore } from "../../uiStateStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";

const visitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null || shell.snoozedUntil == null) return shell;
    const now = new Date();
    const wokeAt = threadWokeAt(shell, { now: now.toISOString() });
    if (wokeAt !== null) return { ...shell, wokeAt };
    const remaining = Date.parse(shell.snoozedUntil) - now.getTime();
    if (remaining > 0) {
      const timer = setTimeout(() => get.refreshSelf(), Math.min(remaining, 2_147_483_647));
      get.addFinalizer(() => clearTimeout(timer));
    }
    return shell;
  }).pipe(Atom.withLabel(`web-thread-visit-shell:${key}`));
});

const threadVisitTrackers = new WeakMap<Window, ReturnType<typeof createThreadVisitTracker>>();

function threadVisitTrackerFor(view: Window) {
  const existing = threadVisitTrackers.get(view);
  if (existing) return existing;
  const isViewed = () => {
    const activity = getDocumentActivity(view);
    return activity.visible && activity.focused;
  };
  const tracker = createThreadVisitTracker({
    threadShellAtom: (ref) => visitShell(threadKey(ref)),
    sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
    visit: threadEnvironment.visit,
    markLocalVisit: (ref, visitedAt) =>
      useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt),
    viewingAtom: Atom.make((get) => {
      get.addFinalizer(subscribeDocumentActivity(() => get.setSelf(isViewed()), view));
      return isViewed();
    }).pipe(Atom.withLabel("document-viewed")),
  });
  threadVisitTrackers.set(view, tracker);
  return tracker;
}

// The visit watermark is the one part of the chat view that follows the
// shell's updatedAt, which ticks while a run streams. The tracker subscribes to
// it outside React, so ChatView keeps reading the quiet shell.
export function ThreadVisitWatermark(props: { readonly threadRef: ScopedThreadRef }) {
  useAtomMount(threadVisitTrackerFor(useOwnerWindow())(props.threadRef));
  useThreadHtmlPreviewTheme(props.threadRef);
  return null;
}
