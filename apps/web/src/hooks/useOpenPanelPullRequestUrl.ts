import { scopeProjectRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ProjectId, type ScopedThreadRef } from "@cocode/contracts";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";

import {
  readPullRequestDetailSnapshot,
  resolvePullRequestReferenceHost,
} from "../components/pullRequest/pullRequestDetail.logic";
import { projectChangeRequestUrl } from "@cocode/client-runtime/change-request-links";
import type { PullRequestSurface } from "../rightPanelStore";
import { useProject } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { pullRequestEnvironment } from "../state/pullRequests";
import { useEnvironmentQuery } from "../state/query";
import { environmentServerConfigsAtom } from "../state/server";
import { useSupportsMultiplePullRequests } from "./useSupportsMultiplePullRequests";

function panelPullRequestReference(
  requestedReference: PullRequestSurface | null,
  supportsMultiplePullRequests: boolean,
  repositoryIdentity: Parameters<typeof resolvePullRequestReferenceHost>[1],
) {
  if (requestedReference === null) return null;
  const input = {
    projectId: ProjectId.make(requestedReference.projectId),
    repository: requestedReference.repository,
    number: requestedReference.number,
  };
  return supportsMultiplePullRequests
    ? resolvePullRequestReferenceHost(
        {
          ...input,
          ...(requestedReference.host === undefined ? {} : { host: requestedReference.host }),
        },
        repositoryIdentity,
      )
    : input;
}

function panelQuery(
  surface: PullRequestSurface | null,
  environmentId: EnvironmentId | undefined,
  supportsMultiplePullRequests: boolean,
  identity: Parameters<typeof resolvePullRequestReferenceHost>[1],
) {
  const reference = panelPullRequestReference(surface, supportsMultiplePullRequests, identity);
  if (!surface || !environmentId || !reference) return null;
  const cached = readPullRequestDetailSnapshot(
    typeof window === "undefined" ? undefined : window.localStorage,
    environmentId,
    reference,
  );
  const projectHost = identity?.canonicalKey.split("/")[0];
  const projectUrl =
    surface.host && surface.host.toLowerCase() !== projectHost?.toLowerCase()
      ? null
      : projectChangeRequestUrl(identity, reference.repository, reference.number);
  return {
    atom: pullRequestEnvironment.detail({
      environmentId,
      input: { ...reference, allowStale: false },
    }),
    fallback: cached?.url ?? surface.url ?? projectUrl,
  };
}

function panelOwner(surface: PullRequestSurface | null, threadRef: ScopedThreadRef | null) {
  const environmentId = surface?.environmentId
    ? EnvironmentId.make(surface.environmentId)
    : threadRef?.environmentId;
  return {
    environmentId,
    projectRef:
      surface && environmentId
        ? scopeProjectRef(environmentId, ProjectId.make(surface.projectId))
        : null,
  };
}

export function useOpenPanelPullRequestUrl(
  surface: PullRequestSurface | null,
  threadRef: ScopedThreadRef | null,
) {
  const { environmentId, projectRef } = panelOwner(surface, threadRef);
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(environmentId ?? null);
  const project = useProject(projectRef);
  const query = panelQuery(
    surface,
    environmentId,
    supportsMultiplePullRequests,
    project?.repositoryIdentity,
  );
  return useEnvironmentQuery(query?.atom ?? null).data?.url ?? query?.fallback;
}

export function readOpenPanelPullRequestUrl(
  surface: PullRequestSurface,
  threadRef: ScopedThreadRef | null,
  registry: AtomRegistry.AtomRegistry,
) {
  const { environmentId, projectRef } = panelOwner(surface, threadRef);
  if (!environmentId || !projectRef) return undefined;
  const project = registry.get(environmentProjects.projectAtom(projectRef));
  const query = panelQuery(
    surface,
    environmentId,
    registry.get(environmentServerConfigsAtom).has(environmentId),
    project?.repositoryIdentity,
  );
  if (!query) return undefined;
  return AsyncResult.getOrElse(registry.get(query.atom), () => null)?.url ?? query.fallback;
}
