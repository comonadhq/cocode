import { resolveSidebarRowLayout, type SidebarRowLayout } from "../threadRowLayout.ts";
import type { ThreadGroup } from "@cocode/contracts";
import {
  legacyThreadPullRequestKey,
  resolveThreadCurrentPullRequestLink,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

export function threadGroups<T extends Grouped>(threads: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const members = groups.get(thread.group.id);
    if (members) members.push(thread);
    else groups.set(thread.group.id, [thread]);
  }
  return groups;
}

export function adjacentGroupMembers<T extends Grouped>(
  threads: readonly T[],
  groupsFirst = false,
): readonly T[] {
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  if (groupsFirst)
    return [...groups.values()].flat().concat(threads.filter((thread) => !thread.group));
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...members);
      groups.delete(thread.group.id);
    }
  }
  return result;
}

export function placePinnedGroups<T extends Grouped>(pinned: T[], active: T[]) {
  const pinnedGroups = new Set<string>();
  for (const thread of pinned) if (thread.group) pinnedGroups.add(thread.group.id);
  if (pinnedGroups.size === 0) return;
  const stay: T[] = [];
  for (const thread of active.splice(0)) {
    (thread.group && pinnedGroups.has(thread.group.id) ? pinned : stay).push(thread);
  }
  active.push(...stay);
}

type GroupMember = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
>;

function pullRequestIdentity(thread: GroupMember) {
  if (thread.pullRequests && resolveThreadCurrentPullRequestLink(thread.pullRequests)) {
    return visibleThreadPullRequests(thread.pullRequests)
      .map(threadPullRequestKeyOf)
      .sort()
      .join("\n");
  }
  const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
  return legacy ? threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)) : null;
}

export interface GroupDifferences {
  readonly environment: boolean;
  readonly model: boolean;
  readonly pullRequest: boolean;
  readonly project: boolean;
  readonly multiline: boolean;
  readonly layout: SidebarRowLayout;
}

const DIFFERENCES: readonly GroupDifferences[] = Array.from({ length: 16 }, (_, mask) => {
  const environment = (mask & 1) !== 0;
  const model = (mask & 2) !== 0;
  const pullRequest = (mask & 4) !== 0;
  const project = (mask & 8) !== 0;
  const multiline = Number(environment) + Number(model) + Number(pullRequest) > 1;
  const top = [
    ...(project ? ["projectIcon"] : []),
    "title",
    ...(pullRequest ? ["pullRequest"] : []),
  ];
  const detail = [...(environment ? ["environment:wide"] : []), ...(model ? ["agents"] : [])];
  return {
    environment,
    model,
    pullRequest,
    project,
    multiline,
    layout: resolveSidebarRowLayout({
      top: multiline ? top : [...top, ...detail],
      bottom: multiline ? detail : [],
      keep: multiline ? ["bottom"] : [],
      hidden: [
        "projectIcon",
        "projectName",
        "environment",
        "branch",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
        "time",
      ],
    }),
  };
});

function groupDifferences<T extends GroupMember>(
  first: T,
  members: readonly T[],
  projectKey: (thread: T) => string,
): GroupDifferences {
  const pullRequest = pullRequestIdentity(first);
  const differs = (same: (thread: T) => boolean) => members.some((thread) => !same(thread));
  const differences =
    DIFFERENCES[
      (differs((t) => t.environmentId === first.environmentId) ? 1 : 0) |
        (differs(
          (t) =>
            t.modelSelection.model === first.modelSelection.model &&
            t.modelSelection.instanceId === first.modelSelection.instanceId,
        )
          ? 2
          : 0) |
        (differs((t) => pullRequestIdentity(t) === pullRequest) ? 4 : 0) |
        (differs((t) => projectKey(t) === projectKey(first)) ? 8 : 0)
    ];
  if (!differences) throw new RangeError("Invalid thread group layout");
  return differences;
}

export interface ThreadGroupRow {
  readonly heading: string | null;
  readonly differences: GroupDifferences;
}

export function groupRowsEqual(a: ThreadGroupRow | undefined, b: ThreadGroupRow | undefined) {
  return a === b || (a?.heading === b?.heading && a?.differences === b?.differences);
}

export function threadGroupRows(
  threads: readonly EnvironmentThreadShell[],
  loaded: readonly EnvironmentThreadShell[] = threads,
) {
  const rows = new Map<EnvironmentThreadShell, ThreadGroupRow>();
  const loadedGroups = loaded === threads ? null : threadGroups(loaded);
  for (const [id, members] of threadGroups(threads)) {
    const first = members[0];
    if (!first?.group) continue;
    const differences = groupDifferences(
      first,
      members,
      (t) => `${t.environmentId}:${t.projectId}`,
    );
    const more = (loadedGroups?.get(id)?.length ?? 0) > members.length ? "+" : "";
    for (const thread of members) {
      rows.set(thread, {
        heading: thread === first ? `${first.group.name}  ·  ${members.length}${more}` : null,
        differences,
      });
    }
  }
  return rows;
}
