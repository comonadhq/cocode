import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  BROWSER_EXTENSION_MAX_ARCHIVE_BYTES,
  BrowserExtensionError,
  DEFAULT_BROWSER_PROFILE_ID,
  EnvironmentId,
  type BrowserExtensionListResult,
  type BrowserExtensionSourceInput,
  type BrowserExtensionSourceKind,
  type BrowserExtensionUpdateResult,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
  findBrowserProfile,
  isExtensionEligibleProfileId,
  managedCapabilityDenial,
  parseChromeWebStoreInput,
} from "@cocode/contracts";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { FolderOpenIcon, PackagePlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { mergeBrowserProfiles, useBrowserDefaults } from "~/browser/browserDefaults";
import { resolveEnvironmentOptionLabel } from "~/components/BranchToolbar.logic";
import { previewBridge } from "~/components/preview/previewBridge";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { useManagedPolicy, usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { previewEnvironment } from "~/state/preview";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope, useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

interface ExtensionTarget {
  readonly key: string;
  readonly kind: "desktop" | "server";
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

interface PendingConfirmation {
  readonly mode: "install" | "update";
  readonly target: ExtensionTarget;
  readonly profileId: string;
  readonly profileName: string;
  readonly staged: StagedBrowserExtension;
}

type OpResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const DesktopExtensionsKeySchema = Schema.fromJsonString(
  Schema.Tuple([EnvironmentId, Schema.String]),
);
const decodeDesktopExtensionsKey = Schema.decodeUnknownOption(DesktopExtensionsKeySchema);

const EMPTY_EXTENSIONS_ATOM = Atom.make<
  AsyncResult.AsyncResult<BrowserExtensionListResult, BrowserExtensionError>
>(AsyncResult.success({ extensions: [] }));

const desktopExtensionsAtom = Atom.family((key: string) =>
  Atom.make(() => {
    const parsed = decodeDesktopExtensionsKey(key);
    if (Option.isNone(parsed) || previewBridge === null) {
      return Effect.succeed<BrowserExtensionListResult>({ extensions: [] });
    }
    const [environmentId, profileId] = parsed.value;
    const bridge = previewBridge;
    return Effect.tryPromise({
      try: () => bridge.listExtensions({ environmentId, profileId }),
      catch: (cause) =>
        new BrowserExtensionError({
          reason: "runtime-error",
          detail: formatExtensionError(cause),
        }),
    });
  }),
);

const browserProfileListsAtom = environmentAtomList(
  "browser-extensions:list-profiles",
  (environmentId) => previewEnvironment.listProfiles({ environmentId, input: {} }),
);

const SOURCE_LABELS: Readonly<Record<BrowserExtensionSourceKind, string>> = {
  "chrome-web-store": "Web Store",
  crx: "CRX",
  zip: "ZIP",
  unpacked: "Unpacked",
};

function extractCauseMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const value = Reflect.get(cause, "message");
    if (typeof value === "string") return value;
  }
  return String(cause);
}

function formatExtensionError(cause: unknown): string {
  const raw = extractCauseMessage(cause);
  const ipcStripped = raw.replace(/^Error invoking remote method '[^']+':\s*/, "");
  const taggedStripped = ipcStripped.replace(/^[A-Za-z]+Error:\s*/, "");
  return taggedStripped.trim() || "The extension operation failed.";
}

function uniquePermissions(
  permissions: ReadonlyArray<string>,
  hostPermissions: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [...new Set([...permissions, ...hostPermissions])];
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function runBridgeCall<A>(call: () => Promise<A>): Promise<OpResult<A>> {
  try {
    return { ok: true, value: await call() };
  } catch (cause) {
    return { ok: false, message: formatExtensionError(cause) };
  }
}

async function runServerCommand<A, E>(
  call: () => Promise<AtomCommandResult<A, E>>,
): Promise<OpResult<A>> {
  try {
    const result = await call();
    if (result._tag === "Failure") {
      return { ok: false, message: formatExtensionError(squashAtomCommandFailure(result)) };
    }
    return { ok: true, value: result.value };
  } catch (cause) {
    return { ok: false, message: formatExtensionError(cause) };
  }
}

export function BrowserExtensionsSetting() {
  const { environment: scopedEnvironment } = useSettingsScope();
  const { environments } = useEnvironments();
  const serverConfigs = useServerConfigs();
  const browserDefaults = useBrowserDefaults();
  const primaryPolicy = usePrimaryManagedPolicy();

  const readableEnvironmentIds = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const serverBrowserEnvironments = environments.filter(
    (candidate) =>
      serverConfigs.get(candidate.environmentId)?.environment.capabilities.serverBrowser === true,
  );
  const queriedProfileEnvIds = serverBrowserEnvironments
    .map((candidate) => candidate.environmentId)
    .filter((id) => readableEnvironmentIds.has(id));
  const reportedProfileResults = useAtomValue(
    browserProfileListsAtom(environmentIdsKey(queriedProfileEnvIds)),
  );
  const reportedProfileLists = reportedProfileResults.flatMap((result) =>
    AsyncResult.isSuccess(result) ? [result.value.profiles] : [],
  );

  const availableProfiles = mergeBrowserProfiles(
    isElectron ? browserDefaults.profiles : [],
    ...reportedProfileLists,
  ).filter((profile) => isExtensionEligibleProfileId(profile.id));

  const targets: ExtensionTarget[] = [];
  if (isElectron && previewBridge !== null) {
    for (const candidate of environments) {
      const envLabel = resolveEnvironmentOptionLabel({
        isPrimary: candidate.environmentId === environments[0]?.environmentId,
        environmentId: candidate.environmentId,
        runtimeLabel: candidate.label,
      });
      targets.push({
        key: `desktop:${candidate.environmentId}`,
        kind: "desktop",
        environmentId: candidate.environmentId,
        label: environments.length > 1 ? `Desktop · ${envLabel}` : "Desktop browser",
      });
    }
  }
  for (const candidate of environments) {
    if (
      serverConfigs.get(candidate.environmentId)?.environment.capabilities
        .serverBrowserExtensions !== true
    ) {
      continue;
    }
    const envLabel = resolveEnvironmentOptionLabel({
      isPrimary: candidate.environmentId === environments[0]?.environmentId,
      environmentId: candidate.environmentId,
      runtimeLabel: candidate.label,
    });
    targets.push({
      key: `server:${candidate.environmentId}`,
      kind: "server",
      environmentId: candidate.environmentId,
      label:
        isElectron || environments.length > 1 ? `Server browser · ${envLabel}` : "Server browser",
    });
  }

  const defaultTarget =
    (scopedEnvironment
      ? targets.find((candidate) => candidate.environmentId === scopedEnvironment.environmentId)
      : undefined) ?? targets[0];

  const [selectedTargetKey, setSelectedTargetKey] = useState<string | null>(null);
  const activeTarget =
    targets.find((candidate) => candidate.key === selectedTargetKey) ?? defaultTarget ?? null;

  const [selectedProfileId, setSelectedProfileId] = useState<string>(DEFAULT_BROWSER_PROFILE_ID);
  const activeProfile =
    findBrowserProfile(availableProfiles, selectedProfileId) ??
    findBrowserProfile(availableProfiles, DEFAULT_BROWSER_PROFILE_ID) ??
    availableProfiles[0];
  const profileId = activeProfile?.id ?? DEFAULT_BROWSER_PROFILE_ID;
  const profileName = activeProfile?.name ?? "Default";

  const targetPolicy = useManagedPolicy(activeTarget?.environmentId);
  const policyDenial =
    managedCapabilityDenial(targetPolicy, "browserExtensions") ??
    (activeTarget?.kind === "desktop"
      ? managedCapabilityDenial(primaryPolicy, "browserExtensions")
      : undefined);

  const serverEnvId = activeTarget?.kind === "server" ? activeTarget.environmentId : null;
  const canReadServer = useEnvironmentScope(serverEnvId, AuthOrchestrationReadScope);
  const canWriteServer = useAtomValue(
    previewEnvironment.stageExtension.permissionAtom(serverEnvId),
  );
  const canReadServerFs = useEnvironmentScope(serverEnvId, AuthFilesystemReadScope);

  const activeListAtom =
    activeTarget?.kind === "desktop" && previewBridge !== null
      ? desktopExtensionsAtom(JSON.stringify([activeTarget.environmentId, profileId]))
      : serverEnvId !== null && canReadServer
        ? previewEnvironment.listExtensions({
            environmentId: serverEnvId,
            input: { profileId },
          })
        : EMPTY_EXTENSIONS_ATOM;
  const listResult = useAtomValue(activeListAtom);
  const refreshActiveList = useAtomRefresh(activeListAtom);

  const runStageServerExtension = useAtomCommand(previewEnvironment.stageExtension, {
    reportFailure: false,
  });
  const runInstallServerExtension = useAtomCommand(previewEnvironment.installExtension, {
    reportFailure: false,
  });
  const runSetServerExtensionEnabled = useAtomCommand(previewEnvironment.setExtensionEnabled, {
    reportFailure: false,
  });
  const runUninstallServerExtension = useAtomCommand(previewEnvironment.uninstallExtension, {
    reportFailure: false,
  });
  const runUpdateServerExtension = useAtomCommand(previewEnvironment.updateExtension, {
    reportFailure: false,
  });

  const [storeInput, setStoreInput] = useState("");
  const [unpackedPathInput, setUnpackedPathInput] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const archiveFileInputRef = useRef<HTMLInputElement>(null);

  const extensions: ReadonlyArray<InstalledBrowserExtension> = AsyncResult.isSuccess(listResult)
    ? listResult.value.extensions
    : [];
  const listLoading =
    activeTarget !== null &&
    (activeTarget.kind === "desktop" || canReadServer) &&
    AsyncResult.isWaiting(listResult);
  const listError = AsyncResult.isFailure(listResult)
    ? activeTarget?.kind === "desktop"
      ? formatExtensionError(Cause.squash(listResult.cause))
      : formatEnvironmentQueryError(listResult.cause)
    : null;

  const selectionLocked = busyAction !== null || pendingConfirmation !== null;
  const mutationsBlocked =
    activeTarget === null ||
    policyDenial !== undefined ||
    (activeTarget.kind === "server" && !canWriteServer) ||
    busyAction !== null;

  const stageSource = async (target: ExtensionTarget, source: BrowserExtensionSourceInput) => {
    setActionError(null);
    setConfirmError(null);
    setBusyAction("stage");
    let outcome: OpResult<StagedBrowserExtension>;
    if (target.kind === "desktop") {
      const bridge = previewBridge;
      outcome =
        bridge === null
          ? { ok: false, message: "The desktop preview bridge is unavailable." }
          : await runBridgeCall(() =>
              bridge.stageExtension({ environmentId: target.environmentId, profileId, source }),
            );
    } else {
      outcome = await runServerCommand(() =>
        runStageServerExtension({
          environmentId: target.environmentId,
          input: { profileId, source },
        }),
      );
    }
    setBusyAction(null);
    if (!outcome.ok) {
      setActionError(outcome.message);
      return;
    }
    setPendingConfirmation({
      mode: "install",
      target,
      profileId,
      profileName,
      staged: outcome.value,
    });
  };

  const handleWebStoreSubmit = () => {
    if (activeTarget === null || mutationsBlocked) return;
    const trimmed = storeInput.trim();
    if (trimmed === "") return;
    if (parseChromeWebStoreInput(trimmed) === null) {
      setActionError("Enter a Chrome Web Store URL or 32-character extension ID.");
      return;
    }
    void stageSource(activeTarget, { kind: "chrome-web-store", storeInput: trimmed });
  };

  const handlePickArchive = async () => {
    if (activeTarget === null || mutationsBlocked) return;
    if (activeTarget.kind === "desktop" && previewBridge !== null) {
      const bridge = previewBridge;
      setActionError(null);
      setBusyAction("pick");
      const picked = await runBridgeCall(() => bridge.pickExtensionSource("archive"));
      setBusyAction(null);
      if (!picked.ok) {
        setActionError(picked.message);
        return;
      }
      if (picked.value !== null) {
        await stageSource(activeTarget, picked.value);
      }
      return;
    }
    archiveFileInputRef.current?.click();
  };

  const handleArchiveFileSelected = async (file: File | undefined) => {
    if (file === undefined || activeTarget === null) return;
    if (file.size > BROWSER_EXTENSION_MAX_ARCHIVE_BYTES) {
      setActionError("Extension archives must be 25 MB or smaller.");
      return;
    }
    const lowerName = file.name.toLowerCase();
    const format = lowerName.endsWith(".crx") ? "crx" : lowerName.endsWith(".zip") ? "zip" : null;
    if (format === null) {
      setActionError("Select a .crx or .zip extension archive.");
      return;
    }
    setActionError(null);
    setBusyAction("stage");
    const encoded = await runBridgeCall(async () =>
      bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    );
    if (!encoded.ok) {
      setActionError(encoded.message);
      setBusyAction(null);
      return;
    }
    await stageSource(activeTarget, {
      kind: "archive",
      fileName: file.name,
      format,
      bytesBase64: encoded.value,
    });
  };

  const handlePickUnpackedDesktop = async () => {
    if (activeTarget?.kind !== "desktop" || previewBridge === null || mutationsBlocked) return;
    const bridge = previewBridge;
    setActionError(null);
    setBusyAction("pick");
    const picked = await runBridgeCall(() => bridge.pickExtensionSource("unpacked"));
    setBusyAction(null);
    if (!picked.ok) {
      setActionError(picked.message);
      return;
    }
    if (picked.value !== null) {
      await stageSource(activeTarget, picked.value);
    }
  };

  const handleStageServerUnpacked = () => {
    if (activeTarget?.kind !== "server" || mutationsBlocked || !canReadServerFs) return;
    const directoryPath = unpackedPathInput.trim();
    if (directoryPath === "") return;
    void stageSource(activeTarget, { kind: "unpacked", directoryPath });
  };

  const handleConfirmPending = async () => {
    if (pendingConfirmation === null || busyAction !== null) return;
    const current = pendingConfirmation;
    setConfirmError(null);
    setBusyAction("confirm");
    let outcome: OpResult<InstalledBrowserExtension>;
    if (current.target.kind === "desktop") {
      const bridge = previewBridge;
      outcome =
        bridge === null
          ? { ok: false, message: "The desktop preview bridge is unavailable." }
          : await runBridgeCall(() =>
              bridge.installExtension({
                environmentId: current.target.environmentId,
                profileId: current.profileId,
                stagingToken: current.staged.stagingToken,
              }),
            );
    } else {
      outcome = await runServerCommand(() =>
        runInstallServerExtension({
          environmentId: current.target.environmentId,
          input: { profileId: current.profileId, stagingToken: current.staged.stagingToken },
        }),
      );
    }
    setBusyAction(null);
    if (!outcome.ok) {
      setConfirmError(outcome.message);
      return;
    }
    toastManager.add({
      type: "success",
      title:
        current.mode === "update"
          ? `Updated ${current.staged.name} to ${current.staged.version}`
          : `Installed ${current.staged.name}`,
    });
    if (current.mode === "install") {
      setStoreInput("");
      setUnpackedPathInput("");
    }
    setPendingConfirmation(null);
    refreshActiveList();
  };

  const handleToggleEnabled = async (extension: InstalledBrowserExtension, enabled: boolean) => {
    if (activeTarget === null || mutationsBlocked) return;
    setActionError(null);
    setBusyAction(`toggle:${extension.extensionId}`);
    let outcome: OpResult<InstalledBrowserExtension>;
    if (activeTarget.kind === "desktop") {
      const bridge = previewBridge;
      outcome =
        bridge === null
          ? { ok: false, message: "The desktop preview bridge is unavailable." }
          : await runBridgeCall(() =>
              bridge.setExtensionEnabled({
                environmentId: activeTarget.environmentId,
                profileId,
                extensionId: extension.extensionId,
                enabled,
              }),
            );
    } else {
      outcome = await runServerCommand(() =>
        runSetServerExtensionEnabled({
          environmentId: activeTarget.environmentId,
          input: { profileId, extensionId: extension.extensionId, enabled },
        }),
      );
    }
    setBusyAction(null);
    if (!outcome.ok) {
      setActionError(outcome.message);
      return;
    }
    refreshActiveList();
  };

  const handleCheckUpdate = async (extension: InstalledBrowserExtension) => {
    if (activeTarget === null || mutationsBlocked) return;
    setActionError(null);
    setConfirmError(null);
    setBusyAction(`update:${extension.extensionId}`);
    let outcome: OpResult<BrowserExtensionUpdateResult>;
    if (activeTarget.kind === "desktop") {
      const bridge = previewBridge;
      outcome =
        bridge === null
          ? { ok: false, message: "The desktop preview bridge is unavailable." }
          : await runBridgeCall(() =>
              bridge.updateExtension({
                environmentId: activeTarget.environmentId,
                profileId,
                extensionId: extension.extensionId,
              }),
            );
    } else {
      outcome = await runServerCommand(() =>
        runUpdateServerExtension({
          environmentId: activeTarget.environmentId,
          input: { profileId, extensionId: extension.extensionId },
        }),
      );
    }
    setBusyAction(null);
    if (!outcome.ok) {
      setActionError(outcome.message);
      return;
    }
    const updateResult = outcome.value;
    if (updateResult.status === "up-to-date") {
      toastManager.add({
        type: "info",
        title: `${extension.name} is up to date`,
      });
    } else if (updateResult.status === "updated") {
      toastManager.add({
        type: "success",
        title: `Updated ${updateResult.extension.name} to ${updateResult.extension.version}`,
      });
      refreshActiveList();
    } else {
      setPendingConfirmation({
        mode: "update",
        target: activeTarget,
        profileId,
        profileName,
        staged: updateResult.staged,
      });
    }
  };

  const handleUninstall = async (extension: InstalledBrowserExtension) => {
    if (activeTarget === null || mutationsBlocked) return;
    setActionError(null);
    setBusyAction(`remove:${extension.extensionId}`);
    let outcome: OpResult<unknown>;
    if (activeTarget.kind === "desktop") {
      const bridge = previewBridge;
      outcome =
        bridge === null
          ? { ok: false, message: "The desktop preview bridge is unavailable." }
          : await runBridgeCall(() =>
              bridge.uninstallExtension({
                environmentId: activeTarget.environmentId,
                profileId,
                extensionId: extension.extensionId,
              }),
            );
    } else {
      outcome = await runServerCommand(() =>
        runUninstallServerExtension({
          environmentId: activeTarget.environmentId,
          input: { profileId, extensionId: extension.extensionId },
        }),
      );
    }
    setBusyAction(null);
    if (!outcome.ok) {
      setActionError(outcome.message);
      return;
    }
    toastManager.add({ type: "success", title: `Removed ${extension.name}` });
    refreshActiveList();
  };

  const expandedList =
    pendingConfirmation !== null
      ? uniquePermissions(
          pendingConfirmation.staged.expandedPermissions,
          pendingConfirmation.staged.expandedHostPermissions,
        )
      : [];
  const requestedList =
    pendingConfirmation !== null
      ? uniquePermissions(
          pendingConfirmation.staged.permissions,
          pendingConfirmation.staged.hostPermissions,
        )
      : [];

  return (
    <SettingsRow
      {...searchableSetting("browser-extensions")}
      description="Install Manifest V3 extensions per persistent profile. Incognito profiles never load extensions."
      status={
        policyDenial ??
        (activeTarget?.kind === "server" && !canWriteServer
          ? "This connection does not have permission to manage browser extensions."
          : activeTarget === null
            ? "Connect to a desktop app or a server with browser extension support."
            : undefined)
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {targets.length > 1 && activeTarget !== null ? (
            <Select
              value={activeTarget.key}
              disabled={selectionLocked}
              onValueChange={(value) => {
                if (value !== null) {
                  setSelectedTargetKey(value);
                  setActionError(null);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label="Browser extension runtime">
                <SelectValue>
                  {(value: string | null) =>
                    targets.find((candidate) => candidate.key === value)?.label ??
                    activeTarget.label
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {targets.map((candidate) => (
                  <SelectItem key={candidate.key} value={candidate.key}>
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Select
            value={profileId}
            disabled={selectionLocked}
            onValueChange={(value) => {
              if (value !== null) {
                setSelectedProfileId(value);
                setActionError(null);
              }
            }}
          >
            <SelectTrigger size="sm" aria-label="Extension profile">
              <SelectValue>
                {(value: string | null) =>
                  (value !== null
                    ? findBrowserProfile(availableProfiles, value)?.name
                    : undefined) ?? "Default"
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {availableProfiles.map((profile) => (
                <SelectItem key={profile.id} value={profile.id}>
                  {profile.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    >
      <div className="mt-2 mb-2 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-52 flex-1">
            <Input
              nativeInput
              size="sm"
              aria-label="Chrome Web Store URL or ID"
              placeholder="Chrome Web Store URL or extension ID"
              disabled={mutationsBlocked}
              value={storeInput}
              onChange={(event) => setStoreInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleWebStoreSubmit();
                }
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={mutationsBlocked || storeInput.trim() === ""}
            onClick={handleWebStoreSubmit}
          >
            {busyAction === "stage" ? "Checking…" : "Review & install"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={mutationsBlocked}
            onClick={() => void handlePickArchive()}
          >
            <PackagePlusIcon />
            Add CRX / ZIP
          </Button>
          {activeTarget?.kind === "desktop" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={mutationsBlocked}
              onClick={() => void handlePickUnpackedDesktop()}
            >
              <FolderOpenIcon />
              Load unpacked
            </Button>
          ) : null}
          <input
            ref={archiveFileInputRef}
            type="file"
            accept=".crx,.zip"
            className="hidden"
            aria-label="Upload extension archive"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              void handleArchiveFileSelected(file);
            }}
          />
        </div>

        {activeTarget?.kind === "server" && canReadServerFs ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-52 flex-1">
              <Input
                nativeInput
                size="sm"
                aria-label="Server unpacked extension path"
                placeholder="Unpacked extension directory on server"
                disabled={mutationsBlocked}
                value={unpackedPathInput}
                onChange={(event) => setUnpackedPathInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleStageServerUnpacked();
                  }
                }}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={mutationsBlocked || unpackedPathInput.trim() === ""}
              onClick={handleStageServerUnpacked}
            >
              <FolderOpenIcon />
              Load unpacked
            </Button>
          </div>
        ) : null}

        {actionError !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {actionError}
          </p>
        ) : null}

        {listError !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {listError}
          </p>
        ) : null}

        <div className="overflow-hidden rounded-lg border border-border/60">
          {listLoading && extensions.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-muted-foreground">Loading extensions…</div>
          ) : extensions.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-muted-foreground">
              No extensions installed in {profileName}.
            </div>
          ) : (
            extensions.map((extension, index) => {
              const permissionCount =
                extension.permissions.length + extension.hostPermissions.length;
              return (
                <div
                  key={extension.extensionId}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-3 px-3 py-2.5",
                    index > 0 && "border-t border-border/60",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {extension.name}
                      </span>
                      <Badge size="sm" variant="outline">
                        v{extension.version}
                      </Badge>
                      <Badge size="sm" variant="secondary">
                        {SOURCE_LABELS[extension.sourceKind]}
                      </Badge>
                      {extension.loadError ? (
                        <Badge size="sm" variant="error">
                          Load error
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {extension.description ? `${extension.description} · ` : ""}
                      {permissionCount === 0
                        ? "No extra permissions"
                        : `${permissionCount} ${permissionCount === 1 ? "permission" : "permissions"}`}
                    </p>
                    {extension.loadError ? (
                      <p className="text-xs text-destructive">{extension.loadError}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {extension.sourceKind === "chrome-web-store" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={mutationsBlocked}
                        aria-label={`Check updates for ${extension.name}`}
                        onClick={() => void handleCheckUpdate(extension)}
                      >
                        <RefreshCwIcon />
                        {busyAction === `update:${extension.extensionId}` ? "Checking…" : "Update"}
                      </Button>
                    ) : null}
                    <Switch
                      checked={extension.enabled}
                      disabled={mutationsBlocked}
                      aria-label={`Enable ${extension.name}`}
                      onCheckedChange={(checked) =>
                        void handleToggleEnabled(extension, Boolean(checked))
                      }
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={mutationsBlocked}
                      aria-label={`Remove ${extension.name}`}
                      onClick={() => void handleUninstall(extension)}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <AlertDialog
        open={pendingConfirmation !== null}
        onOpenChange={(open) => {
          if (!open && busyAction !== "confirm") {
            setPendingConfirmation(null);
            setConfirmError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingConfirmation?.mode === "update"
                ? `Approve permissions for ${pendingConfirmation.staged.name}?`
                : `Install ${pendingConfirmation?.staged.name ?? "extension"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingConfirmation?.mode === "update"
                ? `Version ${pendingConfirmation.staged.version} requests additional permissions.`
                : `Version ${pendingConfirmation?.staged.version ?? ""} (${pendingConfirmation ? SOURCE_LABELS[pendingConfirmation.staged.sourceKind] : ""}) will load in ${pendingConfirmation?.profileName ?? "Default"}.`}
            </AlertDialogDescription>
            {pendingConfirmation !== null ? (
              <div className="mt-2 space-y-2 text-left text-xs">
                <p className="font-mono text-muted-foreground">
                  ID: {pendingConfirmation.staged.extensionId}
                </p>
                {pendingConfirmation.mode === "update" && expandedList.length > 0 ? (
                  <div className="space-y-1 rounded-md border border-border/60 p-2.5">
                    <p className="font-medium text-foreground">New permissions requested</p>
                    <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {expandedList.map((permission) => (
                        <li key={permission} className="font-mono">
                          {permission}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div className="space-y-1 rounded-md border border-border/60 p-2.5">
                  <p className="font-medium text-foreground">Requested permissions</p>
                  {requestedList.length === 0 ? (
                    <p className="text-muted-foreground">None declared in manifest.json.</p>
                  ) : (
                    <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {requestedList.map((permission) => (
                        <li key={permission} className="font-mono">
                          {permission}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {confirmError !== null ? (
                  <p role="alert" className="text-xs text-destructive">
                    {confirmError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={busyAction === "confirm"}
              render={<Button variant="outline" disabled={busyAction === "confirm"} />}
            >
              Cancel
            </AlertDialogClose>
            <Button disabled={busyAction === "confirm"} onClick={() => void handleConfirmPending()}>
              {busyAction === "confirm"
                ? pendingConfirmation?.mode === "update"
                  ? "Updating…"
                  : "Installing…"
                : pendingConfirmation?.mode === "update"
                  ? "Approve & update"
                  : "Install extension"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsRow>
  );
}
