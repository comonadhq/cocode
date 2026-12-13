import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, type ScopedThreadRef } from "@cocode/contracts";
import { AsyncResult } from "effect/reactivity";
import { useContext } from "react";

import { configuredHostedAppUrl } from "../hostedPairing";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "../diffPanelStore";
import {
  resolveActiveReferenceCopyTarget,
  type ActiveReferenceCopyTarget,
  type ResolveActiveReferenceCopyTargetInput,
} from "../lib/copyThreadReference";
import {
  previewNavStatus,
  type ThreadPreviewState,
  readThreadPreviewState,
  useThreadPreviewState,
} from "../previewStateStore";
import {
  ISSUES_PANEL_REF,
  type RightPanelSurface,
  issueSurfaceReference,
  PULL_REQUESTS_PANEL_REF,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import { useQuietThreadShell, useServerConfigs } from "../state/entities";
import { issueEnvironment } from "../state/issues";
import { useEnvironmentQuery } from "../state/query";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import {
  readOpenPanelPullRequestUrl,
  useOpenPanelPullRequestUrl,
} from "./useOpenPanelPullRequestUrl";

interface UseActiveCopyReferenceTargetInput {
  readonly panelRef: ScopedThreadRef | null;
  readonly fallbackEnvironmentId?: EnvironmentId | null | undefined;
  readonly fallbackIssueUrl?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly thread: ResolveActiveReferenceCopyTargetInput["thread"];
}

function panelOwner({ panelRef, fallbackEnvironmentId }: UseActiveCopyReferenceTargetInput) {
  const id = panelRef?.environmentId;
  return id && id !== PULL_REQUESTS_PANEL_REF.environmentId && id !== ISSUES_PANEL_REF.environmentId
    ? id
    : (fallbackEnvironmentId ?? null);
}

function browserUrl(surface: RightPanelSurface | null, preview: ThreadPreviewState | null) {
  if (surface?.kind !== "preview" || !surface.resourceId || !preview) return null;
  const status = previewNavStatus(
    preview.sessions[surface.resourceId] ?? null,
    preview.desktopByTabId[surface.resourceId] ?? null,
  );
  return status._tag === "Idle" ? null : status.url;
}

function sideThread(surface: RightPanelSurface | null, environmentId: EnvironmentId | null) {
  return surface?.kind === "thread" && environmentId
    ? scopeThreadRef(environmentId, surface.threadId)
    : null;
}

function issueQuery(
  surface: RightPanelSurface | null,
  panelEnvironmentId: EnvironmentId | null,
  configs: ReturnType<typeof useServerConfigs>,
) {
  if (surface?.kind !== "issue") return null;
  const environmentId = surface.environmentId
    ? EnvironmentId.make(surface.environmentId)
    : panelEnvironmentId;
  return environmentId && configs.get(environmentId)?.environment.capabilities.issues === true
    ? issueEnvironment.detail({ environmentId, input: issueSurfaceReference(surface) })
    : null;
}

export function useActiveCopyReferenceReader(
  input: UseActiveCopyReferenceTargetInput & { readonly activeSurface: RightPanelSurface | null },
) {
  const registry = useContext(RegistryContext);
  return () => {
    const { activeSurface, panelRef, thread, workspaceRoot, fallbackIssueUrl } = input;
    const panelEnvironmentId = panelOwner(input);
    const sideRef = sideThread(activeSurface, panelEnvironmentId);
    const issue =
      activeSurface?.kind === "issue"
        ? issueQuery(activeSurface, panelEnvironmentId, registry.get(environmentServerConfigsAtom))
        : null;
    const detail = issue ? AsyncResult.getOrElse(registry.get(issue), () => null) : null;
    return resolveActiveReferenceCopyTarget({
      activeSurface,
      panelEnvironmentId,
      thread,
      workspaceRoot,
      browserUrl: browserUrl(
        activeSurface,
        activeSurface?.kind === "preview" && panelRef ? readThreadPreviewState(panelRef) : null,
      ),
      pullRequestUrl:
        activeSurface?.kind === "pull-request"
          ? readOpenPanelPullRequestUrl(activeSurface, panelRef, registry)
          : null,
      issueUrl:
        activeSurface?.kind === "issue"
          ? (detail?.url ?? activeSurface.url ?? fallbackIssueUrl)
          : null,
      diffSelection:
        activeSurface?.kind === "diff" && panelRef
          ? selectThreadDiffPanelSelection(useDiffPanelStore.getState(), panelRef)
          : null,
      sideThreadTitle: sideRef
        ? registry.get(environmentThreadShells.threadShellAtom(sideRef))?.title
        : null,
      hostedAppUrl: configuredHostedAppUrl(),
    });
  };
}

export function useActiveCopyReferenceTarget(
  input: UseActiveCopyReferenceTargetInput,
): ActiveReferenceCopyTarget | null {
  const { panelRef, thread, workspaceRoot, fallbackIssueUrl } = input;
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const panelEnvironmentId = panelOwner(input);
  const preview = useThreadPreviewState(activeSurface?.kind === "preview" ? panelRef : null);
  const pullRequestUrl = useOpenPanelPullRequestUrl(
    activeSurface?.kind === "pull-request" ? activeSurface : null,
    panelRef,
  );
  const diffSelection = useDiffPanelStore((state) =>
    activeSurface?.kind === "diff" && panelRef
      ? selectThreadDiffPanelSelection(state, panelRef)
      : null,
  );
  const side = useQuietThreadShell(sideThread(activeSurface, panelEnvironmentId));
  const issue = useEnvironmentQuery(
    issueQuery(activeSurface, panelEnvironmentId, useServerConfigs()),
  ).data;
  return resolveActiveReferenceCopyTarget({
    activeSurface,
    panelEnvironmentId,
    thread,
    workspaceRoot,
    browserUrl: browserUrl(activeSurface, preview),
    pullRequestUrl,
    issueUrl:
      activeSurface?.kind === "issue"
        ? (issue?.url ?? activeSurface.url ?? fallbackIssueUrl)
        : null,
    diffSelection,
    sideThreadTitle: side?.title,
    hostedAppUrl: configuredHostedAppUrl(),
  });
}
