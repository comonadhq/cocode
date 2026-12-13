import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@cocode/client-runtime/state/entities";
import type { KeybindingCommand, ScopedThreadRef } from "@cocode/contracts";
import { type NavigateOptions, RouterContextProvider, useRouter } from "@tanstack/react-router";
import { T } from "gt-react";
import { type CSSProperties, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { ComposerHandleContext } from "../composerHandleContext";
import { useOpenThreadFamily } from "../hooks/useOpenThreadFamily";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { moveWorkspaceFocus, startWorkspaceFocusIn } from "../lib/workspaceFocus";
import { usePanelAnimationSettings } from "../panelAnimations";
import type { AppRouter } from "../router";
import {
  type CommandHandlers,
  registerCommands,
  runMainWindowCommand,
} from "../shortcuts/dispatcher";
import { useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import {
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "../threadRoutes";
import {
  closeAllThreadPopouts,
  closeThreadPopout,
  revealThreadPopout,
  useThreadPopoutStore,
  type ThreadPopout,
} from "../threadPopoutStore";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "./ui/empty";
import { dispatchPreviewAction } from "./preview/previewActionBus";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

function createPopoutRouter(router: AppRouter): AppRouter {
  const navigate = (options: NavigateOptions) => {
    const location = router.buildLocation(options);
    const target = useThreadPopoutStore
      .getState()
      .popouts.find((popout) => isThreadRoutePathname(location.pathname, popout.threadRef));
    if (target === undefined) {
      void window.desktopBridge?.revealWindow();
      return router.navigate(options);
    }
    revealThreadPopout(target.threadRef);
    return Promise.resolve();
  };
  return Object.create(router, { navigate: { value: navigate } });
}

const MAIN_WINDOW_COMMANDS = [
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.new",
  "chat.newLocal",
  "chat.newWithoutProject",
  "usage.open",
] as const satisfies ReadonlyArray<KeybindingCommand>;

function startPopoutWindow(view: Window): () => void {
  const commands: CommandHandlers = {};
  for (const command of MAIN_WINDOW_COMMANDS) {
    commands[command] = (event) => {
      if (!runMainWindowCommand(command, event)) return false;
      void window.desktopBridge?.revealWindow();
    };
  }
  commands["preview.toggle"] = (event) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchPreviewAction("toggle-panel", view);
  };
  const moveFocus = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction, undefined, view.document);
  };
  const stops = [
    startWorkspaceFocusIn(view.document),
    registerCommands(commands, { view }),
    // Capture phase, so the key also leaves widgets that swallow keys, such as the terminal.
    registerCommands(
      { "workspace.focusNext": moveFocus(1), "workspace.focusPrevious": moveFocus(-1) },
      { view, capture: true },
    ),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

function ThreadPopoutWindow({ popout }: { readonly popout: ThreadPopout }) {
  const { threadRef, ChatView } = popout;
  const router = useRouter();
  const [popoutRouter] = useState(() => createPopoutRouter(router));
  const shell = useQuietThreadShell(threadRef);
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  const unlistedDetail = useEnvironmentThread(
    shell === null ? threadRef.environmentId : null,
    shell === null ? threadRef.threadId : null,
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  useOpenThreadFamily(threadRef, bootstrapComplete && shell === null);
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const gone =
    hidden ||
    resolveThreadRouteRenderState({
      bootstrapComplete,
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: unlistedDetail,
      draftThreadExists: false,
    }) === "missing";
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes the native window once its thread is deleted, archived or hidden by a tag filter
  useEffect(() => {
    if (gone) closeThreadPopout(threadRef);
  }, [gone, threadRef]);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- starts the pop-out window's key scopes and area focus, and stops them when it closes
  useEffect(() => startPopoutWindow(popout.window), [popout.window]);
  const panelAnimations = usePanelAnimationSettings();

  if (gone) return null;
  const panelStyle: CSSProperties & { "--panel-animation-duration": string } = {
    "--panel-animation-duration": `${panelAnimations.durationMs}ms`,
  };
  return createPortal(
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={panelStyle}
    >
      <title>{shell?.title}</title>
      <RouterContextProvider router={popoutRouter}>
        <OwnerWindowContext value={popout.window}>
          <PortalContainerContext value={popout.popups}>
            <ConfirmDialogHost />
            <SharedTooltipProvider>
              <ComposerHandleContext value={null}>
                <ChatView
                  environmentId={threadRef.environmentId}
                  threadId={threadRef.threadId}
                  routeKind="server"
                />
              </ComposerHandleContext>
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
    </div>,
    popout.chat,
  );
}

export function ThreadPopoutHost() {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes the native windows when a route without the app shell, such as /connect, unmounts this host
  useEffect(() => closeAllThreadPopouts, []);
  return popouts.map((popout) => <ThreadPopoutWindow key={popout.key} popout={popout} />);
}

export function PoppedOutThreadState({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>This thread is in its own window</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button size="sm" onClick={() => closeThreadPopout(threadRef)}>
          <T>Bring back here</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => revealThreadPopout(threadRef)}>
          <T>Show window</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
