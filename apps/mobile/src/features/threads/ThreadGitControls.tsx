import * as Dialog from "../../components/ui/Dialog";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  AuthSourceControlWriteScope,
  EnvironmentId,
  type GitRunStackedActionResult,
  ThreadId,
  type ThreadPullRequestLink,
  type VcsStatusResult,
} from "@cocode/contracts";
import {
  type GitActionRequestInput,
  requiresDefaultBranchConfirmation,
  resolveQuickAction,
} from "@cocode/client-runtime/state/vcs";
import {
  linkedPullRequestMenuIcon,
  linkedPullRequestMenuTitle,
  selectInlineLinkedPullRequests,
  threadPullRequestKeyOf,
} from "@cocode/client-runtime/thread-pull-requests";
import { useQuietThreadShell } from "../../state/entities";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useNavigation } from "@react-navigation/native";
import { sourceControlClients } from "@cocode/client-runtime/source-control-clients";

import { useEnvironmentScope } from "../../state/session";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import type { ThreadTerminalMenuInput } from "../terminal/terminalMenu";
export { threadTerminalMenu } from "../terminal/terminalMenu";
import { compactMenuBranchLabel, linkedPullRequestMenuSubtitle } from "./ThreadGitControls.logic";

function compactMenuStatus(gitStatus: VcsStatusResult | null): string {
  if (!gitStatus) {
    return "Checking status";
  }
  if (!gitStatus.isRepo) {
    return "Not a repo";
  }

  const parts: string[] = [];
  if (gitStatus.hasWorkingTreeChanges) {
    parts.push(`${gitStatus.workingTree.files.length} changed`);
  } else if (gitStatus.aheadCount === 0 && gitStatus.behindCount === 0) {
    parts.push("Clean");
  }
  if (gitStatus.aheadCount > 0) {
    parts.push(`${gitStatus.aheadCount} ahead`);
  }
  if (gitStatus.behindCount > 0) {
    parts.push(`${gitStatus.behindCount} behind`);
  }
  if (gitStatus.pr?.state === "open") {
    const { shortLabel } = sourceControlClients.get(
      gitStatus.sourceControlProvider?.kind,
    ).changeRequest;
    parts.push(`${shortLabel} #${gitStatus.pr.number}`);
  }

  return parts.join(" · ");
}

type QuickActionIcon =
  | "arrow.down.circle"
  | "arrow.up.right.circle"
  | "checkmark.circle"
  | "arrow.up.circle";

export type ThreadGitMenuProps = {
  readonly environmentId: EnvironmentId | string;
  readonly threadId: ThreadId | string;
  readonly currentBranch: string | null;
  readonly hasThread?: boolean;
  /** The project tracks repositories besides its folder, which then need not be one itself. */
  readonly tracksRepositories?: boolean;
  readonly gitStatus: VcsStatusResult | null;
  readonly gitOperationLabel: string | null;
  readonly onOpenFilesInspector?: () => void;
  readonly onOpenGitInspector?: () => void;
  readonly onMergeBack?: () => void;
  readonly onPull: () => Promise<void>;
  readonly onRunAction: (input: GitActionRequestInput) => Promise<GitRunStackedActionResult | null>;
};

export type ThreadGitControlsProps = ThreadGitMenuProps &
  ThreadTerminalMenuInput & {
    readonly canOpenFiles: boolean;
  };

function useThreadGitControlModel(props: ThreadGitMenuProps) {
  const navigation = useNavigation();
  const environmentId = props.environmentId;
  const resolvedEnvironmentId = environmentId ? EnvironmentId.make(String(environmentId)) : null;
  const canWriteSourceControl = useEnvironmentScope(
    resolvedEnvironmentId,
    AuthSourceControlWriteScope,
  );
  const threadId = props.threadId;
  const thread = useQuietThreadShell(
    props.hasThread !== false && resolvedEnvironmentId !== null && threadId
      ? { environmentId: resolvedEnvironmentId, threadId: ThreadId.make(String(threadId)) }
      : null,
  );
  const runtime = useRemoteEnvironmentRuntime(resolvedEnvironmentId);
  const linkedPullRequests = runtime?.serverConfig ? (thread?.pullRequests ?? []) : [];
  const openPullRequest = useOpenPullRequest(thread ? { context: thread } : undefined);
  const { gitStatus, gitOperationLabel, onPull, onRunAction } = props;

  const currentBranchLabel = gitStatus?.refName ?? props.currentBranch ?? "Detached HEAD";
  const busy = gitOperationLabel !== null;
  const isRepo = gitStatus?.isRepo ?? true;
  const hasPrimaryRemote = gitStatus?.hasPrimaryRemote ?? false;
  const isDefaultRef = gitStatus?.isDefaultRef ?? false;

  const quickAction = (() => {
    if (!isRepo) {
      return {
        label: "Git unavailable",
        disabled: true,
        kind: "show_hint" as const,
        hint: "This workspace is not a git repository.",
      };
    }
    const action = resolveQuickAction(gitStatus, busy, isDefaultRef, hasPrimaryRemote);
    return !canWriteSourceControl && (action.kind === "run_pull" || action.kind === "run_action")
      ? {
          ...action,
          disabled: true,
          hint: "This connection cannot change source control.",
        }
      : action;
  })();

  const quickActionHint = quickAction.disabled
    ? (quickAction.hint ?? "This action is unavailable.")
    : null;

  const quickActionIcon: QuickActionIcon = (() => {
    if (quickAction.kind === "run_pull") return "arrow.down.circle";
    if (quickAction.kind === "open_pr") return "arrow.up.right.circle";
    if (quickAction.kind === "run_action") {
      if (quickAction.action === "commit") return "checkmark.circle";
      if (quickAction.action === "push" || quickAction.action === "commit_push")
        return "arrow.up.circle";
    }
    return "arrow.up.right.circle";
  })();

  const openExistingPr = async () => {
    const { shortLabel, singular } = sourceControlClients.get(
      gitStatus?.sourceControlProvider?.kind,
    ).changeRequest;
    const prUrl = gitStatus?.pr?.state === "open" ? gitStatus.pr.url : null;
    if (!prUrl) {
      Dialog.alert(`No open ${shortLabel}`, `This branch does not have an open ${singular}.`);
      return;
    }
    if (!(await openPullRequest(prUrl))) {
      Dialog.alert(`Unable to open ${shortLabel}`, `The ${singular} could not be opened.`);
    }
  };

  const openLinkedPullRequest = async (link: ThreadPullRequestLink) => {
    if (await openPullRequest(link.url)) return;
    const { shortLabel, singular } = (
      sourceControlClients.findByChangeRequestUrl(link.url) ?? sourceControlClients.get(undefined)
    ).changeRequest;
    Dialog.alert(`Unable to open ${shortLabel}`, `The ${singular} could not be opened.`);
  };

  const openAllLinkedPullRequests = () => {
    navigation.navigate("ThreadPullRequests", {
      environmentId: String(environmentId),
      threadId: String(threadId),
    });
  };

  const runActionWithPrompt = async (input: GitActionRequestInput) => {
    if (!canWriteSourceControl) return;
    const confirmableAction =
      input.action === "push" ||
      input.action === "create_pr" ||
      input.action === "commit_push" ||
      input.action === "commit_push_pr"
        ? input.action
        : null;
    const branchName = gitStatus?.refName;
    if (
      branchName &&
      confirmableAction &&
      !input.featureBranch &&
      requiresDefaultBranchConfirmation(input.action, isDefaultRef)
    ) {
      if (props.hasThread === false) {
        Dialog.alert(
          "Choose a feature branch",
          "Switch branches before publishing changes from this draft.",
        );
        return;
      }
      navigation.navigate("GitConfirm", {
        environmentId: String(environmentId),
        threadId: String(threadId),
        confirmAction: confirmableAction,
      });
      return;
    }

    await onRunAction(input);
  };

  const runQuickAction = async () => {
    if (quickAction.disabled) return;
    if (quickAction.kind === "open_pr") {
      await openExistingPr();
      return;
    }
    if (quickAction.kind === "run_pull") {
      await onPull();
      return;
    }
    if (quickAction.kind === "run_action" && quickAction.action) {
      await runActionWithPrompt({ action: quickAction.action });
    }
  };

  const openReview = () => {
    navigation.navigate("ThreadReview", {
      environmentId: EnvironmentId.make(String(environmentId)),
      threadId: ThreadId.make(String(threadId)),
    });
  };

  const openGitInspector = () => {
    if (props.onOpenGitInspector) {
      props.onOpenGitInspector();
      return;
    }
    navigation.navigate("GitOverview", {
      environmentId: String(environmentId),
      threadId: String(threadId),
    });
  };

  return {
    currentBranchLabel,
    isRepo,
    linkedPullRequests,
    openAllLinkedPullRequests,
    openGitInspector,
    openLinkedPullRequest,
    openReview,
    quickAction,
    quickActionHint,
    quickActionIcon,
    runQuickAction,
  };
}

export function useThreadGitMenuDefinition(props: ThreadGitMenuProps): AppBarMenu | null {
  const model = useThreadGitControlModel(props);
  // A plain folder that tracks repositories has no branch of its own; its turns still have diffs.
  const repositoriesOnly = !model.isRepo && props.tracksRepositories === true;
  const linkedPrPlan = selectInlineLinkedPullRequests(
    model.linkedPullRequests,
    props.gitStatus?.pr?.state === "open" ? props.gitStatus.pr.url : null,
    model.quickAction.kind,
  );
  const linkedPrItems: AppBarMenuItem[] = linkedPrPlan.inline.map(({ link }) => ({
    id: `git-linked-pr-${threadPullRequestKeyOf(link)}`,
    title: linkedPullRequestMenuTitle(link),
    icon: linkedPullRequestMenuIcon(link),
    subtitle: linkedPullRequestMenuSubtitle(link),
    onPress: () => {
      void model.openLinkedPullRequest(link);
    },
  }));
  const first = linkedPrPlan.inline[0];
  if (linkedPrPlan.hasOverflow && first) {
    const { plural } = (
      sourceControlClients.findByChangeRequestUrl(first.link.url) ??
      sourceControlClients.get(undefined)
    ).changeRequest;
    linkedPrItems.push({
      id: "git-linked-prs-all",
      title: `Linked ${plural}`,
      icon: PullRequestGlyph.stack,
      subtitle: `${linkedPrPlan.openCount} open · ${linkedPrPlan.totalCount} linked`,
      onPress: model.openAllLinkedPullRequests,
    });
  }
  return {
    title: "Git controls",
    icon: "point.topleft.down.curvedto.point.bottomright.up",
    separateBackground: false,
    items: [
      ...(repositoriesOnly
        ? // A worktree thread of such a folder still has a branch: its repositories are on it.
          props.currentBranch === null
          ? []
          : [
              {
                id: "git-status",
                title: compactMenuBranchLabel(props.currentBranch),
                icon: "point.topleft.down.curvedto.point.bottomright.up",
                disabled: true,
                subtitle: "Repository worktrees",
                onPress: () => {},
              },
            ]
        : [
            {
              id: "git-status",
              title: compactMenuBranchLabel(model.currentBranchLabel),
              icon: "point.topleft.down.curvedto.point.bottomright.up",
              disabled: true,
              subtitle: compactMenuStatus(props.gitStatus),
              onPress: () => {},
            },
          ]),
      ...(linkedPrItems.length > 0
        ? [{ id: "git-linked-prs", inline: true, items: linkedPrItems }]
        : []),
      ...(!repositoriesOnly && !linkedPrPlan.quickActionDuplicatesLinkedPr
        ? [
            {
              id: "git-quick-action",
              title: model.quickAction.label,
              icon: model.quickActionIcon,
              disabled: model.quickAction.disabled,
              subtitle: model.quickActionHint ?? undefined,
              onPress: () => {
                void model.runQuickAction();
              },
            },
          ]
        : []),
      {
        id: "git-review",
        title: "Review changes",
        icon: "text.bubble",
        disabled: !(model.isRepo || repositoriesOnly) || props.hasThread === false,
        subtitle:
          props.hasThread === false
            ? "Available after the first message"
            : repositoriesOnly
              ? "Turn diffs"
              : "Turn diffs and worktree changes",
        onPress: model.openReview,
      },
      ...(props.onMergeBack
        ? [
            {
              id: "git-merge-back",
              title: "Merge back to source",
              icon: PullRequestGlyph.merged,
              subtitle: "Bring this thread's latest turn into its source",
              onPress: props.onMergeBack,
            },
          ]
        : []),
      {
        id: "git-more",
        title: "More",
        icon: "ellipsis",
        disabled: props.hasThread === false,
        subtitle:
          props.hasThread === false
            ? "Available after the first message"
            : repositoriesOnly
              ? "Repositories"
              : props.tracksRepositories === true
                ? "Commit, branches, repositories"
                : "Commit, files, branches",
        onPress: model.openGitInspector,
      },
    ],
  };
}
