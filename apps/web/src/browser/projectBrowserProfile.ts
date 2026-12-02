import { executeAtomQuery } from "@cocode/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type BrowserProfile,
  type EnvironmentId,
  type PreviewListProfilesResult,
  type PreviewRuntime,
  type ScopedThreadRef,
} from "@cocode/contracts";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import { useAtomValue } from "@effect/atom-react";
import { Atom, AsyncResult } from "effect/reactivity";

import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentSupportsServerBrowser, useServerConfigs } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";

import {
  mergeBrowserProfiles,
  resolveProjectBrowserProfile,
  useBrowserDefaults,
  type BrowserDefaults,
} from "./browserDefaults";
import { useDesktopLoadsLoopback } from "./previewRuntime";

const IDLE_PROFILES_ATOM = Atom.make(AsyncResult.initial<PreviewListProfilesResult, never>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("preview:list-profiles:idle"),
);

export async function resolvePreviewOpenProfileId(input: {
  readonly threadRef: ScopedThreadRef;
  readonly defaults: BrowserDefaults;
  readonly runtime: PreviewRuntime | undefined;
  readonly explicitProfileId?: string | undefined;
}): Promise<string | undefined> {
  if (input.explicitProfileId !== undefined) {
    return input.explicitProfileId;
  }
  const threadShell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(input.threadRef));
  const quietThread = appAtomRegistry.get(
    environmentThreadDetails.quietThreadAtom(input.threadRef),
  );
  const draftThread = useComposerDraftStore.getState().getDraftThreadByRef(input.threadRef);
  const projectId =
    threadShell?.projectId ??
    quietThread?.projection.thread.projectId ??
    draftThread?.projectId ??
    null;
  const serverSettings =
    appAtomRegistry
      .get(environmentPresentations.serverConfigsAtom)
      .get(input.threadRef.environmentId)?.settings ?? null;

  if (input.runtime === "server") {
    if (draftThread === undefined) {
      return undefined;
    }
    const projectBrowserProfileId =
      serverSettings === null
        ? null
        : resolveProjectSettings(serverSettings, projectId).settings.projectBrowserProfileId;
    if (projectBrowserProfileId === null) {
      return undefined;
    }
    let reported: PreviewListProfilesResult | null = null;
    if (readEnvironmentScope(input.threadRef.environmentId, AuthOrchestrationReadScope)) {
      const listAtom = previewEnvironment.listProfiles({
        environmentId: input.threadRef.environmentId,
        input: {},
      });
      const cached = appAtomRegistry.get(listAtom);
      if (AsyncResult.isSuccess(cached)) {
        reported = cached.value;
      } else {
        const fetched = await executeAtomQuery(appAtomRegistry, listAtom, { reportFailure: false });
        if (fetched._tag === "Success") {
          reported = fetched.value;
        }
      }
    }
    const profiles =
      reported === null
        ? input.defaults.profiles
        : mergeBrowserProfiles(input.defaults.profiles, reported.profiles);
    const fallbackProfileId = reported?.defaultProfileId ?? input.defaults.profileId;
    return resolveProjectBrowserProfile({
      profiles,
      fallbackProfileId,
      serverSettings,
      projectId,
    }).profileId;
  }

  return resolveProjectBrowserProfile({
    profiles: input.defaults.profiles,
    fallbackProfileId: input.defaults.profileId,
    serverSettings,
    projectId,
  }).profileId;
}

export function useEnvironmentBrowserProfiles(environmentId: EnvironmentId | null): {
  readonly profiles: ReadonlyArray<BrowserProfile>;
  readonly fallbackProfileId: string;
} {
  const browserDefaults = useBrowserDefaults();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const supportsServerBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const desktopLoadsLoopback = useDesktopLoadsLoopback(environmentId);
  const queryRemote = environmentId !== null && canRead && supportsServerBrowser;
  const reported = useAtomValue(
    queryRemote
      ? previewEnvironment.listProfiles({ environmentId, input: {} })
      : IDLE_PROFILES_ATOM,
  );
  if (queryRemote && AsyncResult.isSuccess(reported)) {
    const usesServerFallback =
      !isElectron || (environmentId !== primaryEnvironmentId && !desktopLoadsLoopback);
    return {
      profiles: mergeBrowserProfiles(browserDefaults.profiles, reported.value.profiles),
      fallbackProfileId: usesServerFallback
        ? reported.value.defaultProfileId
        : browserDefaults.profileId,
    };
  }
  return {
    profiles: browserDefaults.profiles,
    fallbackProfileId: browserDefaults.profileId,
  };
}

export function useThreadEffectiveBrowserProfileId(threadRef: ScopedThreadRef): string {
  const browserDefaults = useBrowserDefaults();
  const threadShell = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const draftProjectId = useComposerDraftStore(
    (state) => state.getDraftThreadByRef(threadRef)?.projectId ?? null,
  );
  const serverSettings = useServerConfigs().get(threadRef.environmentId)?.settings ?? null;
  return resolveProjectBrowserProfile({
    profiles: browserDefaults.profiles,
    fallbackProfileId: browserDefaults.profileId,
    serverSettings,
    projectId: threadShell?.projectId ?? draftProjectId,
  }).profileId;
}
