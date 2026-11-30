import {
  IssueTrackerKind,
  type IssueLinkedPullRequest,
  issueTrackerBindingScopes,
  type IssueRef,
  type IssueTrackerConnectionList,
  type PullRequestRef,
  type RepositoryIdentity,
} from "@cocode/contracts";
import {
  LINEAR_HOST,
  LINEAR_KIND,
  parseLinearIssueUrl,
} from "@cocode/issue-tracker-linear/shared/issueUrl";

import { sourceControlClients } from "./sourceControlClients.ts";
import type { EnvironmentProject } from "./state/shell.ts";

type LinkProject = Pick<EnvironmentProject, "id" | "environmentId" | "repositoryIdentity">;

export function linkedIssuePullRequestRef(
  issue: Pick<IssueRef, "projectId" | "tracker" | "host">,
  link: Pick<IssueLinkedPullRequest, "url" | "repository" | "number">,
): PullRequestRef | null {
  const definition = sourceControlClients.find(issue.tracker);
  if (definition === undefined) return null;
  const parsed = sourceControlClients.parseChangeRequestUrl(link.url);
  const target = parsed?.definition.kind === definition.kind ? parsed.link : null;
  const host = target?.authority ?? target?.host ?? issue.host;
  return {
    projectId: issue.projectId,
    ...(host === undefined ? {} : { host }),
    repository: target?.repository ?? link.repository,
    number: target?.number ?? link.number,
  };
}

const issueBindingsByRepository = new WeakMap<
  RepositoryIdentity,
  ReturnType<typeof sourceControlClients.issueBindings>
>();

/** The hosts and scopes a project's git-host tracker is bound to, the way the server resolves them. */
function projectIssueBindings(project: LinkProject) {
  const identity = project.repositoryIdentity;
  if (identity == null) return [];
  const cached = issueBindingsByRepository.get(identity);
  if (cached !== undefined) return cached;
  const bindings = sourceControlClients
    .issueBindings(identity)
    .map((binding) => ({ ...binding, scope: binding.scope.toLowerCase() }));
  issueBindingsByRepository.set(identity, bindings);
  return bindings;
}

function linkAuthority(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

function parseStandaloneIssueLink(url: string) {
  try {
    const link = parseLinearIssueUrl(new URL(url));
    return link === null ? null : { tracker: LINEAR_KIND, link };
  } catch {
    return null;
  }
}

/** Whether `url` is a standalone tracker's issue link, which only bindings can resolve. */
export function isStandaloneIssueLink(url: string): boolean {
  return parseStandaloneIssueLink(url) !== null;
}

const LINEAR_LINK_HINT_PATTERN = new RegExp(
  `${LINEAR_HOST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::\\d*)?/`,
  "i",
);

/** A cheap pre-check, so text without such a link never asks for the bindings. */
export function mayContainStandaloneIssueLink(text: string): boolean {
  return LINEAR_LINK_HINT_PATTERN.test(text);
}

/**
 * A standalone tracker link resolves through the project bound to its scope, else any bound to
 * the tracker, and only through an account whose credential reaches the workspace it names: team
 * keys repeat across workspaces, so a link elsewhere stays an ordinary link.
 */
function resolveStandaloneIssueLink<Project extends LinkProject>(
  url: string,
  projects: ReadonlyArray<Project>,
  trackers: IssueTrackerConnectionList | undefined,
  preferredProjectId: string | undefined,
): { readonly project: Project; readonly ref: IssueRef } | null {
  const parsed = trackers === undefined ? null : parseStandaloneIssueLink(url);
  if (parsed === null || trackers === undefined) return null;
  const { tracker, link } = parsed;
  const accounts = new Set(
    [...trackers.trackers, ...(trackers.accounts ?? [])]
      .filter(
        (connection) =>
          connection.tracker === tracker &&
          connection.account !== null &&
          connection.workspace?.toLowerCase() === link.workspace.toLowerCase(),
      )
      .map((connection) => connection.accountId ?? null),
  );
  if (accounts.size === 0) return null;
  const bindings = { ...trackers.bindings, ...trackers.accountBindings };
  const onTracker = projects.flatMap((project) => {
    const binding = bindings[project.id];
    return binding?.tracker === tracker && accounts.has(binding.accountId ?? null)
      ? [{ project, binding }]
      : [];
  });
  const preferFirst = (candidates: typeof onTracker) =>
    candidates.find((candidate) => candidate.project.id === preferredProjectId) ?? candidates[0];
  const scope = link.scope.toLowerCase();
  const boundScope = (candidate: (typeof onTracker)[number]) =>
    issueTrackerBindingScopes(candidate.binding).find((key) => key.toLowerCase() === scope);
  const own = preferFirst(onTracker.filter((candidate) => boundScope(candidate) !== undefined));
  const lender = own ?? preferFirst(onTracker);
  if (lender === undefined) return null;
  return {
    project: lender.project,
    ref: {
      projectId: lender.project.id,
      tracker: lender.binding.tracker,
      host: link.host,
      scope: (own && boundScope(own)) ?? link.scope,
      key: link.key,
    },
  };
}

/**
 * The reference an issue link resolves to, and the project it is read through: the project whose
 * tracker binding is that host and scope, else any project on the same tracker and host lending
 * its credentials for a read-only view. The same rule as the server's `IssueService.resolveUrl`,
 * applied on the client so a lookalike hostname matches no project and stays an ordinary link.
 */
export function resolveIssueLinkTarget<Project extends LinkProject>(input: {
  readonly url: string;
  /** The projects of the environment the link is read in. */
  readonly projects: ReadonlyArray<Project>;
  readonly preferredProjectId?: string | undefined;
  /** The environment's standalone trackers and bindings; without them only git-host links resolve. */
  readonly trackers?: IssueTrackerConnectionList | undefined;
}): { readonly project: Project; readonly ref: IssueRef } | null {
  const authority = linkAuthority(input.url);
  if (authority === null) return null;
  const bindings = input.projects.flatMap((project) =>
    projectIssueBindings(project).map((binding) => ({ project, binding })),
  );
  let parsed = sourceControlClients.parseIssueUrl(input.url);
  if (parsed === null) {
    for (const { binding } of bindings) {
      if (binding.host !== authority) continue;
      parsed = sourceControlClients.parseIssueUrl(input.url, binding.tracker);
      if (parsed !== null) break;
    }
  }
  if (parsed === null)
    return resolveStandaloneIssueLink(
      input.url,
      input.projects,
      input.trackers,
      input.preferredProjectId,
    );
  const { definition, link } = parsed;
  // A link names its server's port; a binding does only when its remote or web URL did.
  const onHost = bindings.filter(
    ({ binding }) =>
      binding.tracker === definition.kind &&
      (binding.host === link.host || binding.host === authority),
  );
  const onAuthority = onHost.filter((candidate) => candidate.binding.host === authority);
  const bound = onAuthority.length > 0 ? onAuthority : onHost;
  const preferFirst = (candidates: typeof bound) =>
    candidates.find((candidate) => candidate.project.id === input.preferredProjectId) ??
    candidates[0];
  const own =
    preferFirst(bound.filter((candidate) => candidate.binding.scope === link.scope)) ??
    preferFirst(bound.filter((candidate) => candidate.binding.scope === link.scopeAlias));
  const lender = own ?? preferFirst(bound);
  if (lender === undefined) return null;
  return {
    project: lender.project,
    ref: {
      projectId: lender.project.id,
      tracker: IssueTrackerKind.make(lender.binding.tracker),
      host: lender.binding.host,
      scope: own === undefined ? link.scope : lender.binding.scope,
      key: link.key,
    },
  };
}
