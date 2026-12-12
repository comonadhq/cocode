import { scopedThreadKey, scopeThreadRef } from "@cocode/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@cocode/client-runtime/state/models";
import { threadGroups } from "@cocode/client-runtime/state/thread-groups";
import { resolveThreadCurrentPullRequestLink } from "@cocode/client-runtime/thread-pull-requests";
import type { ThreadGroup } from "@cocode/contracts";
import type { SidebarSection } from "../Sidebar.logic";

export interface Outline {
  readonly id: string;
  readonly group: ThreadGroup;
  readonly environmentId: Thread["environmentId"];
  readonly members: readonly Thread[];
  readonly pullRequestCount: number;
  readonly partial: boolean;
  readonly section: SidebarSection;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly sharedWakeAt: string | null;
}

function hasVisiblePullRequest(thread: Thread) {
  return (
    resolveThreadCurrentPullRequestLink(thread.pullRequests) !== null ||
    thread.linkedPullRequest != null ||
    thread.branchPullRequest != null
  );
}

const startsCollapsed = (section: SidebarSection) => section === "snoozed" || section === "settled";

export function collapseKey(section: SidebarSection, groupId: string) {
  return startsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

export function sidebarOutlines(
  sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>,
  toggled: ReadonlySet<string>,
  activeKey: string | null,
  settledThreads: readonly Thread[],
) {
  const result = new Map<string, Outline>();
  const settledGroups = threadGroups(settledThreads);
  for (const [section, threads] of sections) {
    for (const [groupId, members] of threadGroups(threads)) {
      const first = members[0];
      if (!first?.group) continue;
      const keys = members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id)));
      const id = `group:${section}:${groupId}`;
      const outline = {
        id,
        group: first.group,
        environmentId: first.environmentId,
        section,
        members,
        pullRequestCount: members.filter(hasVisiblePullRequest).length,
        partial:
          section === "settled" && (settledGroups.get(groupId)?.length ?? 0) > members.length,
        active: activeKey !== null && keys.includes(activeKey),
        collapsed: toggled.has(collapseKey(section, groupId)) !== startsCollapsed(section),
        sharedWakeAt:
          section === "snoozed" && members.every((t) => t.snoozedUntil === first.snoozedUntil)
            ? (first.snoozedUntil ?? null)
            : null,
      };
      for (const key of keys) result.set(key, outline);
    }
  }
  return result;
}

export function sidebarGroupTargets(threads: readonly Thread[]) {
  const groups = threadGroups(threads.filter((thread) => thread.archivedAt === null));
  return (
    outline: Pick<Outline, "section" | "group" | "members">,
    canChange: (thread: Thread) => boolean,
  ) => {
    const members = groups.get(outline.group.id) ?? [];
    const pinTargets =
      outline.section === "pinned"
        ? members.filter((thread) => thread.pinnedAt != null)
        : outline.members;
    return {
      members,
      pinTargets,
      canEdit: members.length > 0 && members.every(canChange),
      canPin: pinTargets.length > 0 && pinTargets.every(canChange),
    };
  };
}
