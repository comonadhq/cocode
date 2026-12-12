import { scopedThreadKey } from "@cocode/client-runtime/environment";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { threadCanStartHandoff } from "@cocode/client-runtime/state/peerLinks";
import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadWorkspaceDestination,
} from "@cocode/contracts";
import { Atom } from "effect/reactivity";

import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { registerThreadOverlay } from "../components/chat/threadOverlayRetention";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { projectEnvironment } from "./projects";
import { serverEnvironment } from "./server";

export const canMoveThreadWorkspaceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .threadWorkspaceMoves === true &&
      get(projectEnvironment.moveThreadWorkspace.permissionAtom(environmentId)),
  ),
);

export interface ThreadWorkspaceDialogRequest {
  readonly id: number;
  readonly thread: ScopedThreadRef;
  readonly mode: "project" | "scratch";
  readonly projectId?: ProjectId;
}

export const threadWorkspaceDialogAtom = Atom.make<ThreadWorkspaceDialogRequest | null>(null).pipe(
  Atom.keepAlive,
);

registerThreadOverlay((shown) => {
  const current = appAtomRegistry.get(threadWorkspaceDialogAtom);
  if (current !== null && !shown(scopedThreadKey(current.thread))) {
    appAtomRegistry.set(threadWorkspaceDialogAtom, null);
  }
  const palette = useCommandPaletteStore.getState();
  if (
    palette.open &&
    palette.openIntent?.kind === "change-workspace-folder" &&
    !shown(scopedThreadKey(palette.openIntent.target.thread))
  ) {
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
  }
});

let nextRequestId = 0;

export function openThreadWorkspaceDialog(
  thread: ScopedThreadRef,
  mode: ThreadWorkspaceDestination["type"],
  projectId?: ProjectId,
) {
  if (mode === "directory" || mode === "project-directory") {
    if (isCommandPaletteMounted()) {
      dispatchCommandPalette({ _tag: "OpenWorkspaceFolder", target: { thread, mode } });
    }
    return;
  }
  appAtomRegistry.set(threadWorkspaceDialogAtom, {
    id: ++nextRequestId,
    thread,
    mode,
    ...(mode === "project" && projectId !== undefined ? { projectId } : {}),
  });
}

export function closeThreadWorkspaceDialog(request: ThreadWorkspaceDialogRequest) {
  if (appAtomRegistry.get(threadWorkspaceDialogAtom) === request) {
    appAtomRegistry.set(threadWorkspaceDialogAtom, null);
  }
}

export function readCanMoveThreadWorkspace(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    threadCanStartHandoff(thread.handoff) &&
    appAtomRegistry.get(canMoveThreadWorkspaceAtom(thread.environmentId))
  );
}
