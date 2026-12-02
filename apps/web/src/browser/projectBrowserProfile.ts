import {
  AuthOrchestrationReadScope,
  type BrowserProfile,
  type EnvironmentId,
  type PreviewListProfilesResult,
  type PreviewRuntime,
  type ScopedThreadRef,
} from "@cocode/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom, AsyncResult } from "effect/reactivity";

import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerConfigs } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";

import {
  mergeBrowserProfiles,
  resolveProjectBrowserProfile,
  useBrowserDefaults,
  type BrowserDefaults,
} from "./browserDefaults";
import { previewRuntimeFor } from "./previewRuntime";

const IDLE_PROFILES_ATOM = Atom.make(AsyncResult.initial<PreviewListProfilesResult, never>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("preview:list-profiles:idle"),
);

export function resolvePreviewOpenProfileId(input: {
  readonly threadRef: ScopedThreadRef;
  readonly defaults: BrowserDefaults;
  readonly runtime: PreviewRuntime | undefined;
  readonly explicitProfileId?: string | undefined;
}): string | undefined {
  if (input.explicitProfileId !== undefined) {
    return input.explicitProfileId;
  }
  const threadShell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(input.threadRef));
  const projectId =
    threadShell?.projectId ??
    useComposerDraftStore.getState().getDraftThreadByRef(input.threadRef)?.projectId ??
    null;
  const serverSettings =
    appAtomRegistry
      .get(environmentPresentations.serverConfigsAtom)
      .get(input.threadRef.environmentId)?.settings ?? null;

  if (input.runtime === "server") {
    // Persisted threads resolve against reported-profiles.json on the server.
    if (threadShell !== null) {
      return undefined;
    }
    const reported = appAtomRegistry.get(
      previewEnvironment.listProfiles({
        environmentId: input.threadRef.environmentId,
        input: {},
      }),
    );
    const profiles = AsyncResult.isSuccess(reported)
      ? mergeBrowserProfiles(input.defaults.profiles, reported.value.profiles)
      : input.defaults.profiles;
    const fallbackProfileId = AsyncResult.isSuccess(reported)
      ? reported.value.defaultProfileId
      : input.defaults.profileId;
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
  const queryRemote =
    environmentId !== null &&
    canRead &&
    (!isElectron || previewRuntimeFor(environmentId) === "server");
  const reported = useAtomValue(
    queryRemote
      ? previewEnvironment.listProfiles({ environmentId, input: {} })
      : IDLE_PROFILES_ATOM,
  );
  if (queryRemote && AsyncResult.isSuccess(reported)) {
    return {
      profiles: mergeBrowserProfiles(browserDefaults.profiles, reported.value.profiles),
      fallbackProfileId: reported.value.defaultProfileId,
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
