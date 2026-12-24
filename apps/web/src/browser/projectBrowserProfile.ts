import { parseScopedThreadKey, scopedThreadKey } from "@cocode/client-runtime/environment";
import { executeAtomQuery } from "@cocode/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@cocode/contracts/auth";
import type { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import type { BrowserProfile } from "@cocode/contracts/browserProfile";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import type { PreviewListProfilesResult, PreviewRuntime } from "@cocode/contracts/preview";
import type { ServerSettings } from "@cocode/contracts/settings";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentShell } from "~/state/shell";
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

  const isPersistedThread = threadShell !== null || quietThread !== null;
  if (input.runtime === "server") {
    if (isPersistedThread || draftThread === null) {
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

interface ThreadProfileResolutionContext {
  readonly projectId: ProjectId | null;
  readonly serverSettings: ServerSettings | null;
  readonly ready: boolean;
}

const IDLE_THREAD_PROFILE_CONTEXT: ThreadProfileResolutionContext = {
  projectId: null,
  serverSettings: null,
  ready: false,
};

const IDLE_THREAD_PROFILE_CONTEXT_ATOM = Atom.make(IDLE_THREAD_PROFILE_CONTEXT).pipe(
  Atom.keepAlive,
  Atom.withLabel("preview:thread-profile-context:idle"),
);

const threadProfileContextAtom = Atom.family((threadKey: string) => {
  const ref = parseScopedThreadKey(threadKey);
  if (ref === null) return IDLE_THREAD_PROFILE_CONTEXT_ATOM;
  return Atom.make((get): ThreadProfileResolutionContext => {
    const projectId =
      get(environmentThreadShells.threadShellAtom(ref))?.projectId ??
      get(environmentThreadDetails.quietThreadAtom(ref))?.projection.thread.projectId ??
      null;
    const serverConfig = get(environmentPresentations.serverConfigsAtom).get(ref.environmentId);
    const phase = get(environmentPresentations.connectionPhaseAtom(ref.environmentId));
    const shellStatus = get(environmentShell.statusAtom(ref.environmentId));
    const waitingForRemoteState = phase === "connecting" || phase === "connected";
    const ready =
      !waitingForRemoteState ||
      (serverConfig !== undefined && (projectId !== null || shellStatus === "live"));
    return {
      projectId,
      serverSettings: serverConfig?.settings ?? null,
      ready,
    };
  }).pipe(Atom.withLabel(`preview:thread-profile-context:${threadKey}`));
});

export function useThreadEffectiveBrowserProfileId(
  threadRef: ScopedThreadRef,
  enabled = true,
): { readonly profileId: string; readonly ready: boolean } {
  const browserDefaults = useBrowserDefaults();
  const context = useAtomValue(
    enabled
      ? threadProfileContextAtom(scopedThreadKey(threadRef))
      : IDLE_THREAD_PROFILE_CONTEXT_ATOM,
  );
  const draftProjectId = useComposerDraftStore((state) =>
    enabled ? (state.getDraftThreadByRef(threadRef)?.projectId ?? null) : null,
  );
  const projectId = context.projectId ?? draftProjectId;
  const ready =
    !enabled || context.ready || (context.serverSettings !== null && projectId !== null);
  return {
    profileId: resolveProjectBrowserProfile({
      profiles: browserDefaults.profiles,
      fallbackProfileId: browserDefaults.profileId,
      serverSettings: context.serverSettings,
      projectId,
    }).profileId,
    ready,
  };
}
