import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  type BrowserExtensionId,
  type BrowserExtensionListResult,
  type BrowserExtensionRuntimeAction,
  type InstalledBrowserExtension,
  isExtensionEligibleProfileId,
} from "@cocode/contracts/browserExtension";
import type { DesktopPreviewExtensionStateChangeEvent } from "@cocode/contracts/ipc";
import { managedCapabilityDenial } from "@cocode/contracts/managedPolicy";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  OctagonXIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PuzzleIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { useManagedPolicy, usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { previewBridge } from "./previewBridge";
import {
  type ActiveServerExtensionPopup,
  ServerExtensionPopupPopover,
} from "./ServerExtensionPopupPopover";

const MAX_PINNED_TOOLBAR_EXTENSIONS = 6;

const EMPTY_SERVER_EXTENSIONS_ATOM = Atom.make<
  AsyncResult.AsyncResult<BrowserExtensionListResult, never>
>(AsyncResult.success({ extensions: [] }));

const EMPTY_LIST: BrowserExtensionListResult = { extensions: [] };
const EMPTY_ACTIONS: ReadonlyMap<string, BrowserExtensionRuntimeAction> = new Map();

function extensionIconSrc(
  extension: InstalledBrowserExtension,
  runtimeAction: BrowserExtensionRuntimeAction | undefined,
): string | undefined {
  return (
    runtimeAction?.iconDataUrl ?? extension.action?.defaultIconDataUrl ?? extension.iconDataUrl
  );
}

function extensionTitle(
  extension: InstalledBrowserExtension,
  runtimeAction: BrowserExtensionRuntimeAction | undefined,
): string {
  return runtimeAction?.title || extension.action?.defaultTitle || extension.name;
}

function ExtensionGlyph(props: {
  readonly src: string | undefined;
  readonly name: string;
  readonly badgeText?: string | undefined;
  readonly badgeBackgroundColor?: string | undefined;
  readonly badgeTextColor?: string | undefined;
  readonly dimmed?: boolean | undefined;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center",
        props.dimmed && "opacity-50",
      )}
    >
      {props.src ? (
        <img src={props.src} alt="" className="size-4 rounded-xs object-contain" />
      ) : (
        <PuzzleIcon className="size-3.5" aria-hidden />
      )}
      {props.badgeText ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -right-1 -bottom-1 max-w-4 truncate rounded-xs px-0.5 text-4xs leading-3 font-semibold"
          style={{
            backgroundColor: props.badgeBackgroundColor ?? "var(--color-primary)",
            color: props.badgeTextColor ?? "var(--color-primary-foreground)",
          }}
        >
          {props.badgeText}
        </span>
      ) : null}
    </span>
  );
}

export interface PreviewExtensionsControlProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string | null;
  readonly runtimeTabId: string | null;
  readonly isServerTab: boolean;
  readonly activeProfileId: string;
  readonly activeProfileName: string;
  readonly serverControlled: boolean;
  readonly hasActivePage: boolean;
  readonly toggleHardStopRef?: RefObject<(() => void) | null>;
}

export function PreviewExtensionsControl(props: PreviewExtensionsControlProps) {
  const {
    environmentId,
    threadId,
    tabId,
    runtimeTabId,
    isServerTab,
    activeProfileId,
    activeProfileName,
    serverControlled,
    hasActivePage,
    toggleHardStopRef,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const serverConfigs = useServerConfigs();
  const targetPolicy = useManagedPolicy(environmentId);
  const primaryPolicy = usePrimaryManagedPolicy();

  const hasDesktopExtensions =
    !isServerTab && previewBridge !== null && typeof previewBridge.listExtensions === "function";
  const hasServerExtensions =
    isServerTab &&
    serverConfigs.get(environmentId)?.environment.capabilities.serverBrowserExtensions === true;
  const supported = hasDesktopExtensions || hasServerExtensions;

  const isIncognito = !isExtensionEligibleProfileId(activeProfileId);
  const policyDenial =
    managedCapabilityDenial(targetPolicy, "browserExtensions") ??
    (hasDesktopExtensions
      ? managedCapabilityDenial(primaryPolicy, "browserExtensions")
      : undefined);

  const serverEnvId = hasServerExtensions ? environmentId : null;
  const canReadServer = useEnvironmentScope(serverEnvId, AuthOrchestrationReadScope);
  const canOperateServer = useAtomValue(
    previewEnvironment.setExtensionsSuspended.permissionAtom(serverEnvId),
  );
  const canWriteServer = useAtomValue(
    previewEnvironment.setExtensionEnabled.permissionAtom(serverEnvId),
  );

  const serverListAtom =
    serverEnvId !== null && !isIncognito && canReadServer
      ? previewEnvironment.listExtensions({
          environmentId: serverEnvId,
          input: { profileId: activeProfileId },
        })
      : EMPTY_SERVER_EXTENSIONS_ATOM;
  const serverListResult = useAtomValue(serverListAtom);
  const refreshServerList = useAtomRefresh(serverListAtom);

  const setServerSuspended = useAtomCommand(previewEnvironment.setExtensionsSuspended, {
    reportFailure: false,
  });
  const setServerEnabled = useAtomCommand(previewEnvironment.setExtensionEnabled, {
    reportFailure: false,
  });
  const triggerServerAction = useAtomCommand(previewEnvironment.triggerExtensionAction, {
    reportFailure: false,
  });
  const closeServerPopup = useAtomCommand(previewEnvironment.closeExtensionPopup, {
    reportFailure: false,
  });
  const openServerOptions = useAtomCommand(previewEnvironment.openExtensionOptions, {
    reportFailure: false,
  });

  const pinnedIds = useClientSettings((settings) => settings.browserPinnedExtensionIds);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const desktopProfileKey =
    hasDesktopExtensions && !isIncognito ? `${environmentId}:${activeProfileId}` : null;
  const [desktopState, setDesktopState] = useState<{
    readonly key: string;
    readonly list: BrowserExtensionListResult;
    readonly actions: ReadonlyMap<string, BrowserExtensionRuntimeAction>;
  } | null>(null);
  const popupContextKey = `${environmentId}:${threadId}:${tabId ?? ""}:${activeProfileId}`;
  const [serverPopupState, setServerPopupState] = useState<{
    readonly contextKey: string;
    readonly popup: ActiveServerExtensionPopup;
  } | null>(null);
  const [popupAnchor, setPopupAnchor] = useState<HTMLElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const activeServerPopup =
    serverPopupState !== null && serverPopupState.contextKey === popupContextKey
      ? serverPopupState.popup
      : null;

  const fetchDesktopState = async (tabForActions: string | null) => {
    if (
      !hasDesktopExtensions ||
      isIncognito ||
      previewBridge === null ||
      desktopProfileKey === null
    ) {
      return;
    }
    const key = desktopProfileKey;
    try {
      const [list, actionSnapshot] = await Promise.all([
        previewBridge.listExtensions({ environmentId, profileId: activeProfileId }),
        typeof previewBridge.listExtensionActions === "function"
          ? previewBridge.listExtensionActions({
              environmentId,
              profileId: activeProfileId,
              ...(tabForActions ? { tabId: tabForActions } : {}),
            })
          : Promise.resolve({
              suspended: false,
              nativeMessagingEnabled: false,
              actions: [] as ReadonlyArray<BrowserExtensionRuntimeAction>,
            }),
      ]);
      if (!Array.isArray(list?.extensions)) return;
      const actions = Array.isArray(actionSnapshot?.actions) ? actionSnapshot.actions : [];
      setDesktopState({
        key,
        list,
        actions: new Map(actions.map((action) => [action.extensionId, action])),
      });
    } catch {
      // Leave the previous snapshot in place if a background refresh races shutdown.
    }
  };

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- loads desktop extension list and subscribes to main-process action/hard-stop updates
  useEffect(() => {
    if (desktopProfileKey === null || previewBridge === null) return;
    let cancelled = false;
    let actionRefreshSeq = 0;
    const bridge = previewBridge;
    const readActions = () =>
      typeof bridge.listExtensionActions === "function"
        ? bridge.listExtensionActions({
            environmentId,
            profileId: activeProfileId,
            ...(runtimeTabId ? { tabId: runtimeTabId } : {}),
          })
        : Promise.resolve({
            suspended: false,
            nativeMessagingEnabled: false,
            actions: [] as ReadonlyArray<BrowserExtensionRuntimeAction>,
          });

    const initialSeq = ++actionRefreshSeq;
    void Promise.all([
      bridge.listExtensions({ environmentId, profileId: activeProfileId }),
      readActions(),
    ])
      .then(([list, actionSnapshot]) => {
        if (cancelled || !Array.isArray(list?.extensions)) return;
        const actions = Array.isArray(actionSnapshot?.actions) ? actionSnapshot.actions : [];
        setDesktopState((current) => ({
          key: desktopProfileKey,
          list,
          actions:
            initialSeq === actionRefreshSeq || current?.key !== desktopProfileKey
              ? new Map(actions.map((action) => [action.extensionId, action]))
              : current.actions,
        }));
      })
      .catch(() => undefined);
    const unsubscribe =
      typeof bridge.onExtensionStateChange === "function"
        ? bridge.onExtensionStateChange((event: DesktopPreviewExtensionStateChangeEvent) => {
            if (
              !event ||
              event.environmentId !== environmentId ||
              event.profileId !== activeProfileId
            ) {
              return;
            }
            const eventActions = Array.isArray(event.actions) ? event.actions : [];
            if (runtimeTabId !== null && typeof bridge.listExtensionActions === "function") {
              setDesktopState((current) => ({
                key: desktopProfileKey,
                list: {
                  ...(current?.key === desktopProfileKey ? current.list : EMPTY_LIST),
                  suspended: event.suspended,
                  nativeMessagingEnabled: event.nativeMessagingEnabled,
                },
                actions:
                  current?.key === desktopProfileKey
                    ? current.actions
                    : new Map(eventActions.map((action) => [action.extensionId, action])),
              }));
              const refreshSeq = ++actionRefreshSeq;
              void readActions()
                .then((actionSnapshot) => {
                  if (cancelled || refreshSeq !== actionRefreshSeq) return;
                  if (!Array.isArray(actionSnapshot?.actions)) return;
                  const actions = actionSnapshot.actions;
                  setDesktopState((current) => ({
                    key: desktopProfileKey,
                    list: {
                      ...(current?.key === desktopProfileKey ? current.list : EMPTY_LIST),
                      suspended: actionSnapshot.suspended,
                      nativeMessagingEnabled: actionSnapshot.nativeMessagingEnabled,
                    },
                    actions: new Map(actions.map((action) => [action.extensionId, action])),
                  }));
                })
                .catch(() => undefined);
              return;
            }
            setDesktopState((current) => ({
              key: desktopProfileKey,
              list: {
                ...(current?.key === desktopProfileKey ? current.list : EMPTY_LIST),
                suspended: event.suspended,
                nativeMessagingEnabled: event.nativeMessagingEnabled,
              },
              actions: new Map(eventActions.map((action) => [action.extensionId, action])),
            }));
          })
        : undefined;
    return () => {
      cancelled = true;
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, [activeProfileId, desktopProfileKey, environmentId, runtimeTabId]);

  const desktopList =
    desktopProfileKey !== null && desktopState?.key === desktopProfileKey
      ? desktopState.list
      : EMPTY_LIST;
  const desktopActions =
    desktopProfileKey !== null && desktopState?.key === desktopProfileKey
      ? desktopState.actions
      : EMPTY_ACTIONS;

  const listData: BrowserExtensionListResult = isIncognito
    ? EMPTY_LIST
    : hasDesktopExtensions
      ? desktopList
      : AsyncResult.isSuccess(serverListResult)
        ? serverListResult.value
        : EMPTY_LIST;

  const extensions = listData.extensions;
  const suspended = !isIncognito && listData.suspended === true;
  const canOperate = policyDenial === undefined && (hasDesktopExtensions || canOperateServer);
  const canWrite = policyDenial === undefined && (hasDesktopExtensions || canWriteServer);

  const pinnedSet = new Set(pinnedIds);
  const pinnedExtensions = isIncognito
    ? []
    : extensions
        .filter((extension) => extension.enabled && pinnedSet.has(extension.extensionId))
        .slice(0, MAX_PINNED_TOOLBAR_EXTENSIONS);

  const reportError = (title: string, cause: unknown) => {
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(cause, messages) ?? gt`An error occurred.`,
    });
  };

  const handleCloseServerPopup = () => {
    const current = activeServerPopup;
    setServerPopupState(null);
    if (current !== null && tabId !== null) {
      void closeServerPopup({
        environmentId,
        input: { threadId, tabId, popupId: current.popupId },
      });
    }
  };

  const handleToggleSuspended = async (nextSuspended: boolean) => {
    if (!supported || isIncognito || !canOperate || busyKey !== null) return;
    setBusyKey("hard-stop");
    let succeeded = false;
    try {
      if (hasDesktopExtensions && previewBridge !== null && desktopProfileKey !== null) {
        const nextState = await previewBridge.setExtensionsSuspended({
          environmentId,
          profileId: activeProfileId,
          suspended: nextSuspended,
        });
        setDesktopState((current) => ({
          key: desktopProfileKey,
          list: {
            extensions: nextState.extensions,
            suspended: nextState.suspended,
            nativeMessagingEnabled: nextState.nativeMessagingEnabled,
          },
          actions: current?.key === desktopProfileKey ? current.actions : EMPTY_ACTIONS,
        }));
        succeeded = true;
      } else if (hasServerExtensions) {
        handleCloseServerPopup();
        const result = await setServerSuspended({
          environmentId,
          input: { profileId: activeProfileId, suspended: nextSuspended },
        });
        if (result._tag === "Failure") {
          reportError(
            nextSuspended
              ? gt`Could not hard stop browser extensions`
              : gt`Could not resume browser extensions`,
            squashAtomCommandFailure(result),
          );
        } else {
          refreshServerList();
          succeeded = true;
        }
      }
      if (succeeded) {
        toastManager.add({
          type: "info",
          title: nextSuspended
            ? gt`Hard stopped all browser extensions`
            : gt`Resumed browser extensions`,
        });
      }
    } catch (cause) {
      reportError(
        nextSuspended
          ? gt`Could not hard stop browser extensions`
          : gt`Could not resume browser extensions`,
        cause,
      );
    }
    setBusyKey(null);
  };

  const onShortcutToggleHardStop = useEffectEvent(() => {
    if (!supported || isIncognito || !canOperate) return;
    void handleToggleSuspended(!suspended);
  });

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- exposes the active Hard Stop toggle callback to PreviewView shortcut handlers
  useEffect(() => {
    if (!toggleHardStopRef) return;
    toggleHardStopRef.current = () => onShortcutToggleHardStop();
    return () => {
      if (toggleHardStopRef.current !== null) toggleHardStopRef.current = null;
    };
  }, [toggleHardStopRef]);

  const handleTriggerExtension = async (
    extension: InstalledBrowserExtension,
    anchorElement: HTMLElement | null,
  ) => {
    if (isIncognito || !canOperate || busyKey !== null) return;
    if (suspended) {
      setMenuOpen(true);
      return;
    }
    if (!extension.enabled) return;
    if (!hasActivePage || !tabId) {
      toastManager.add({
        type: "info",
        title: gt`Open a page before using ${{ name: extension.name }}`,
      });
      return;
    }
    if (hasServerExtensions && !serverControlled) {
      toastManager.add({
        type: "info",
        title: gt`Take control of the tab before using browser extensions`,
      });
      return;
    }

    setBusyKey(`trigger:${extension.extensionId}`);
    try {
      if (hasDesktopExtensions && previewBridge !== null && runtimeTabId !== null) {
        const rect = (anchorElement ?? menuTriggerRef.current)?.getBoundingClientRect();
        const anchor = rect
          ? {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.max(1, Math.round(rect.width)),
              height: Math.max(1, Math.round(rect.height)),
            }
          : undefined;
        setMenuOpen(false);
        await previewBridge.triggerExtensionAction({
          environmentId,
          profileId: activeProfileId,
          tabId: runtimeTabId,
          extensionId: extension.extensionId,
          ...(anchor ? { anchor } : {}),
        });
      } else if (hasServerExtensions) {
        const result = await triggerServerAction({
          environmentId,
          input: { threadId, tabId, extensionId: extension.extensionId },
        });
        if (result._tag === "Failure") {
          reportError(
            gt`Could not run ${{ name: extension.name }}`,
            squashAtomCommandFailure(result),
          );
        } else {
          setMenuOpen(false);
          if (result.value.outcome === "popup") {
            setPopupAnchor(anchorElement ?? menuTriggerRef.current);
            setServerPopupState({
              contextKey: popupContextKey,
              popup: {
                popupId: result.value.popup.popupId,
                extensionId: extension.extensionId,
                extensionName: extension.name,
                width: result.value.popup.width,
                height: result.value.popup.height,
              },
            });
          }
        }
      }
    } catch (cause) {
      reportError(gt`Could not run ${{ name: extension.name }}`, cause);
    }
    setBusyKey(null);
  };

  const handleTogglePin = (extensionId: BrowserExtensionId) => {
    const next = pinnedSet.has(extensionId)
      ? pinnedIds.filter((id) => id !== extensionId)
      : [...pinnedIds, extensionId];
    updateClientSettings({ browserPinnedExtensionIds: next });
  };

  const handleToggleEnabled = async (extension: InstalledBrowserExtension, enabled: boolean) => {
    if (!canWrite || busyKey !== null) return;
    setBusyKey(`toggle:${extension.extensionId}`);
    try {
      if (hasDesktopExtensions && previewBridge !== null) {
        await previewBridge.setExtensionEnabled({
          environmentId,
          profileId: activeProfileId,
          extensionId: extension.extensionId,
          enabled,
        });
        await fetchDesktopState(runtimeTabId);
      } else if (hasServerExtensions) {
        const result = await setServerEnabled({
          environmentId,
          input: { profileId: activeProfileId, extensionId: extension.extensionId, enabled },
        });
        if (result._tag === "Failure") {
          reportError(
            gt`Could not update ${{ name: extension.name }}`,
            squashAtomCommandFailure(result),
          );
        } else {
          refreshServerList();
        }
      }
    } catch (cause) {
      reportError(gt`Could not update ${{ name: extension.name }}`, cause);
    }
    setBusyKey(null);
  };

  const handleOpenOptions = async (extension: InstalledBrowserExtension) => {
    if (isIncognito || suspended || !canOperate || busyKey !== null || !tabId) return;
    setBusyKey(`options:${extension.extensionId}`);
    try {
      if (hasDesktopExtensions && previewBridge !== null && runtimeTabId !== null) {
        await previewBridge.openExtensionOptions({
          environmentId,
          profileId: activeProfileId,
          tabId: runtimeTabId,
          extensionId: extension.extensionId,
        });
        setMenuOpen(false);
      } else if (hasServerExtensions) {
        const result = await openServerOptions({
          environmentId,
          input: { threadId, tabId, extensionId: extension.extensionId },
        });
        if (result._tag === "Failure") {
          reportError(
            gt`Could not open options for ${{ name: extension.name }}`,
            squashAtomCommandFailure(result),
          );
        } else {
          setMenuOpen(false);
        }
      }
    } catch (cause) {
      reportError(gt`Could not open options for ${{ name: extension.name }}`, cause);
    }
    setBusyKey(null);
  };

  const handleManageExtensions = () => {
    setMenuOpen(false);
    void navigate({
      to: "/settings/browser",
      hash: "browser-extensions",
      hashScrollIntoView: false,
    });
  };

  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (!open || isIncognito) return;
    if (hasDesktopExtensions) void fetchDesktopState(runtimeTabId);
    else if (hasServerExtensions && canReadServer) refreshServerList();
  };

  if (!supported) return null;

  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={gt`Browser extensions`}>
      {pinnedExtensions.map((extension) => {
        const runtimeAction = desktopActions.get(extension.extensionId);
        const title = extensionTitle(extension, runtimeAction);
        const actionDisabled =
          !canOperate ||
          busyKey !== null ||
          (runtimeAction !== undefined && !runtimeAction.enabled);
        return (
          <SharedTooltipTrigger
            key={extension.extensionId}
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                aria-label={suspended ? gt`${{ name: title }} (Hard Stopped)` : title}
                disabled={actionDisabled}
                onClick={(event) => void handleTriggerExtension(extension, event.currentTarget)}
              />
            }
            label={suspended ? gt`${{ name: title }} · Hard Stopped` : title}
          >
            <ExtensionGlyph
              src={extensionIconSrc(extension, runtimeAction)}
              name={extension.name}
              badgeText={suspended ? undefined : runtimeAction?.badgeText}
              badgeBackgroundColor={runtimeAction?.badgeBackgroundColor}
              badgeTextColor={runtimeAction?.badgeTextColor}
              dimmed={suspended}
            />
          </SharedTooltipTrigger>
        );
      })}

      <Popover open={menuOpen} onOpenChange={handleMenuOpenChange}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  ref={menuTriggerRef}
                  variant={suspended ? "warning-outline" : "ghost"}
                  size="icon-xs"
                  type="button"
                  className="relative"
                  aria-label={suspended ? gt`Extensions (Hard Stopped)` : gt`Extensions`}
                />
              }
            />
          }
          label={suspended ? gt`Extensions · Hard Stopped` : gt`Extensions`}
        >
          <PuzzleIcon />
          {suspended ? (
            <span
              aria-hidden
              className="pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full bg-destructive"
            />
          ) : null}
        </SharedTooltipTrigger>

        <PopoverPopup align="end" sideOffset={6} width="md" padding="compact">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-medium text-foreground">
                    <T>Extensions</T>
                  </span>
                  {suspended ? (
                    <Badge size="sm" variant="warning">
                      <T>Hard Stopped</T>
                    </Badge>
                  ) : null}
                </div>
                <p className="truncate text-xs text-muted-foreground">{activeProfileName}</p>
              </div>
              {!isIncognito ? (
                <Button
                  size="xs"
                  variant={suspended ? "default" : "destructive-outline"}
                  type="button"
                  disabled={!canOperate || busyKey !== null}
                  onClick={() => void handleToggleSuspended(!suspended)}
                >
                  {suspended ? <PlayIcon /> : <OctagonXIcon />}
                  {suspended ? gt`Resume all` : gt`Hard Stop all`}
                </Button>
              ) : null}
            </div>

            {policyDenial !== undefined ? (
              <p className="rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                {policyDenial}
              </p>
            ) : isIncognito ? (
              <p className="rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                <T>Extensions are disabled in Incognito profiles.</T>
              </p>
            ) : (
              <>
                {suspended ? (
                  <p className="rounded-md border border-warning/30 bg-warning/8 px-2.5 py-2 text-xs text-warning-foreground">
                    <T>
                      All extensions are stopped for this profile. Your per-extension choices are
                      preserved until you resume.
                    </T>
                  </p>
                ) : null}

                {extensions.length === 0 ? (
                  <div className="rounded-md border border-border/60 px-2.5 py-3 text-xs text-muted-foreground">
                    <T>
                      No extensions installed in <Var>{activeProfileName}</Var>.
                    </T>
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto rounded-md border border-border/60">
                    {extensions.map((extension, index) => {
                      const runtimeAction = desktopActions.get(extension.extensionId);
                      const isPinned = pinnedSet.has(extension.extensionId);
                      const canRun =
                        canOperate &&
                        !suspended &&
                        extension.enabled &&
                        busyKey === null &&
                        (runtimeAction === undefined || runtimeAction.enabled);
                      return (
                        <div
                          key={extension.extensionId}
                          className={cn(
                            "flex items-center gap-2 px-2.5 py-2",
                            index > 0 && "border-t border-border/60",
                          )}
                        >
                          <button
                            type="button"
                            disabled={!canRun}
                            className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none hover:text-foreground disabled:cursor-default disabled:opacity-60"
                            onClick={() =>
                              void handleTriggerExtension(extension, menuTriggerRef.current)
                            }
                          >
                            <ExtensionGlyph
                              src={extensionIconSrc(extension, runtimeAction)}
                              name={extension.name}
                              badgeText={suspended ? undefined : runtimeAction?.badgeText}
                              badgeBackgroundColor={runtimeAction?.badgeBackgroundColor}
                              badgeTextColor={runtimeAction?.badgeTextColor}
                              dimmed={suspended || !extension.enabled}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-foreground">
                                {extension.name}
                              </span>
                              {extension.loadError ? (
                                <span className="block truncate text-2xs text-destructive">
                                  {extension.loadError}
                                </span>
                              ) : null}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1">
                            <SharedTooltipTrigger
                              render={
                                <Button
                                  variant="ghost-muted"
                                  size="icon-micro"
                                  type="button"
                                  aria-label={
                                    isPinned
                                      ? gt`Unpin ${{ name: extension.name }}`
                                      : gt`Pin ${{ name: extension.name }}`
                                  }
                                  onClick={() => handleTogglePin(extension.extensionId)}
                                />
                              }
                              label={isPinned ? gt`Unpin from toolbar` : gt`Pin to toolbar`}
                            >
                              {isPinned ? <PinOffIcon /> : <PinIcon />}
                            </SharedTooltipTrigger>

                            {extension.optionsPagePath !== undefined ? (
                              <SharedTooltipTrigger
                                render={
                                  <Button
                                    variant="ghost-muted"
                                    size="icon-micro"
                                    type="button"
                                    disabled={
                                      !canOperate || suspended || !tabId || busyKey !== null
                                    }
                                    aria-label={gt`Options for ${{ name: extension.name }}`}
                                    onClick={() => void handleOpenOptions(extension)}
                                  />
                                }
                                label={gt`Extension options`}
                              >
                                <SlidersHorizontalIcon />
                              </SharedTooltipTrigger>
                            ) : null}

                            <Switch
                              checked={extension.enabled}
                              disabled={!canWrite || busyKey !== null}
                              aria-label={gt`Enable ${{ name: extension.name }}`}
                              onCheckedChange={(checked) =>
                                void handleToggleEnabled(extension, Boolean(checked))
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            <div className="flex items-center justify-between border-t border-border/60 pt-2">
              <Button variant="ghost" size="xs" type="button" onClick={handleManageExtensions}>
                <Settings2Icon />
                <T>Manage Extensions…</T>
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {hasServerExtensions && tabId !== null ? (
        <ServerExtensionPopupPopover
          environmentId={environmentId}
          threadId={threadId}
          tabId={tabId}
          popup={activeServerPopup}
          anchor={popupAnchor}
          onClose={handleCloseServerPopup}
        />
      ) : null}
    </div>
  );
}
