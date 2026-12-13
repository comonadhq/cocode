import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { formatFilePathForClipboard } from "@cocode/client-runtime/media-actions";
import { sourceControlClients } from "@cocode/client-runtime/source-control-clients";
import {
  resolveThreadReferenceCopyTarget,
  threadChipCopyTarget,
  type ThreadReferenceCopyTarget,
} from "@cocode/client-runtime/thread-reference";
import type {
  ComposerContextClipboardFragment,
  EnvironmentId,
  ScopedThreadRef,
  ThreadPullRequestLink,
} from "@cocode/contracts";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@cocode/shared/composerContextClipboard";
import { resolvePathLinkTarget } from "@cocode/shared/fileLinks";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { DiffPanelSelection } from "../diffPanelStore";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { linkedThreadTitle } from "../linkedThreadSurface";
import type { RightPanelSurface } from "../rightPanelStore";

const COPY_FEEDBACK_TOAST_TIMEOUT_MS = 2_500;
let activeCopyFeedbackToastId: ReturnType<typeof toastManager.add> | null = null;

interface CopyReferenceOptions {
  readonly notifySuccess?: boolean;
}

type ActiveReferenceCopyKind =
  | "browser-url"
  | "pull-request"
  | "issue"
  | "file"
  | "folder"
  | "commit"
  | "thread";

export interface ActiveReferenceCopyTarget {
  readonly kind: ActiveReferenceCopyKind;
  readonly value: string;
  readonly description: string;
  readonly fragment?: ComposerContextClipboardFragment;
  readonly clipboardTarget: string;
  readonly paletteTitle: string;
  readonly paletteSearchTerms: ReadonlyArray<string>;
  readonly successTitle: string;
  readonly failureTitle: string;
}

export interface ResolveActiveReferenceCopyTargetInput {
  readonly activeSurface: RightPanelSurface | null;
  readonly browserUrl?: string | null | undefined;
  readonly pullRequestUrl?: string | null | undefined;
  readonly issueUrl?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly diffSelection?: DiffPanelSelection | null | undefined;
  readonly sideThreadTitle?: string | null | undefined;
  readonly panelEnvironmentId?: EnvironmentId | null | undefined;
  readonly thread: {
    readonly threadRef: ScopedThreadRef;
    readonly title: string;
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
    readonly linkedPullRequestUrl?: string | null | undefined;
  } | null;
  readonly hostedAppUrl?: string | undefined;
}

function pullRequestCopyTarget(url: string): ActiveReferenceCopyTarget {
  const terminology = (
    sourceControlClients.findByChangeRequestUrl(url) ?? sourceControlClients.get(undefined)
  ).changeRequest;

  const { shortLabel } = terminology;
  return {
    kind: "pull-request",
    value: url,
    description: url,
    clipboardTarget: `${terminology.singular} link`,
    paletteTitle: `Copy ${shortLabel} link`,
    paletteSearchTerms: ["copy", "pull request", "pr", "mr", "link", "url", "reference"],
    successTitle: `${shortLabel} link copied`,
    failureTitle: `Failed to copy ${shortLabel} link`,
  };
}

function threadCopyTarget(target: ThreadReferenceCopyTarget): ActiveReferenceCopyTarget {
  return {
    ...target,
    paletteTitle: "Copy thread",
    paletteSearchTerms: ["copy", "thread", "thread id", "link", "reference"],
  };
}

function filePathCopyTarget(
  relativePath: string,
  workspaceRoot: string | null | undefined,
): ActiveReferenceCopyTarget {
  const value = formatFilePathForClipboard(
    relativePath,
    resolvePathLinkTarget(relativePath, workspaceRoot ?? ""),
  );
  return {
    kind: "file",
    value,
    description: value,
    clipboardTarget: "file path",
    paletteTitle: "Copy file path",
    paletteSearchTerms: ["copy", "file", "path", "link", "reference"],
    successTitle: "File path copied",
    failureTitle: "Failed to copy file path",
  };
}

export function resolveActiveReferenceCopyTarget(
  input: ResolveActiveReferenceCopyTargetInput,
): ActiveReferenceCopyTarget | null {
  const { activeSurface } = input;
  if (activeSurface !== null) {
    switch (activeSurface.kind) {
      case "preview": {
        const url = input.browserUrl?.trim() ?? "";
        if (url.length > 0) {
          return {
            kind: "browser-url",
            value: url,
            description: url,
            clipboardTarget: "browser URL",
            paletteTitle: "Copy browser URL",
            paletteSearchTerms: ["copy", "browser", "preview", "url", "link", "reference"],
            successTitle: "Browser URL copied",
            failureTitle: "Failed to copy browser URL",
          };
        }
        break;
      }
      case "pull-request": {
        const url = input.pullRequestUrl?.trim() ?? "";
        return url.length > 0 ? pullRequestCopyTarget(url) : null;
      }
      case "issue": {
        const url = input.issueUrl?.trim() ?? "";
        if (url.length === 0) return null;
        return {
          kind: "issue",
          value: url,
          description: url,
          clipboardTarget: "issue link",
          paletteTitle: "Copy issue link",
          paletteSearchTerms: ["copy", "issue", "link", "url", "reference"],
          successTitle: "Issue link copied",
          failureTitle: "Failed to copy issue link",
        };
      }
      case "file": {
        if (
          activeSurface.attachment === undefined &&
          activeSurface.relativePath.trim().length > 0
        ) {
          return filePathCopyTarget(activeSurface.relativePath, input.workspaceRoot);
        }
        break;
      }
      case "files": {
        const workspaceRoot = input.workspaceRoot?.trim() ?? "";
        if (workspaceRoot.length > 0) {
          const value = formatFilePathForClipboard(workspaceRoot);
          return {
            kind: "folder",
            value,
            description: value,
            clipboardTarget: "folder path",
            paletteTitle: "Copy folder path",
            paletteSearchTerms: ["copy", "folder", "directory", "path", "files", "reference"],
            successTitle: "Folder path copied",
            failureTitle: "Failed to copy folder path",
          };
        }
        break;
      }
      case "diff": {
        const selection = input.diffSelection;
        if (
          selection?.kind === "turn" &&
          selection.filePath &&
          selection.filePath.trim().length > 0
        ) {
          return filePathCopyTarget(selection.filePath, input.workspaceRoot);
        }
        if (selection?.kind === "commit" && selection.sha.trim().length > 0) {
          return {
            kind: "commit",
            value: selection.sha,
            description: selection.sha,
            clipboardTarget: "commit SHA",
            paletteTitle: "Copy commit SHA",
            paletteSearchTerms: ["copy", "commit", "sha", "hash", "diff", "reference"],
            successTitle: "Commit SHA copied",
            failureTitle: "Failed to copy commit SHA",
          };
        }
        break;
      }
      case "thread": {
        if (input.panelEnvironmentId) {
          const ref = scopeThreadRef(input.panelEnvironmentId, activeSurface.threadId);
          return threadCopyTarget(
            threadChipCopyTarget(ref, input.sideThreadTitle ?? "", input.hostedAppUrl),
          );
        }
        break;
      }
      case "linked-thread": {
        const ref = scopeThreadRef(activeSurface.environmentId, activeSurface.threadId);
        const title = linkedThreadTitle(activeSurface, activeSurface.label);
        return threadCopyTarget(threadChipCopyTarget(ref, title, input.hostedAppUrl));
      }
      case "pull-requests":
      case "subagents":
      case "device":
      case "terminal":
        break;
      default:
        return activeSurface satisfies never;
    }
  }

  if (input.thread === null) return null;
  const fallback = resolveThreadReferenceCopyTarget({
    threadRef: input.thread.threadRef,
    title: input.thread.title,
    ...(input.thread.pullRequests === undefined ? {} : { pullRequests: input.thread.pullRequests }),
    ...(input.thread.linkedPullRequestUrl === undefined
      ? {}
      : { linkedPullRequestUrl: input.thread.linkedPullRequestUrl }),
    ...(input.hostedAppUrl === undefined ? {} : { hostedAppUrl: input.hostedAppUrl }),
  });
  if (fallback === null) return null;
  return fallback.kind === "pull-request"
    ? pullRequestCopyTarget(fallback.value)
    : threadCopyTarget(fallback);
}

function showCopySuccessToast(title: string, description: string): void {
  if (activeCopyFeedbackToastId !== null) {
    toastManager.close(activeCopyFeedbackToastId);
  }
  activeCopyFeedbackToastId = toastManager.add(
    stackedThreadToast({
      type: "success",
      title,
      description,
      timeout: COPY_FEEDBACK_TOAST_TIMEOUT_MS,
    }),
  );
}

export async function copyThreadReference(
  target: ActiveReferenceCopyTarget | ThreadReferenceCopyTarget,
  options?: CopyReferenceOptions,
): Promise<void> {
  const fragment = target.fragment ? encodeComposerContextFragment(target.fragment) : null;
  try {
    const didCopy = await writeTextToClipboard(
      target.value,
      target.clipboardTarget,
      fragment ? { [COMPOSER_CONTEXT_CLIPBOARD_MIME]: fragment } : undefined,
    );
    if (didCopy && options?.notifySuccess) {
      showCopySuccessToast(target.successTitle, target.description);
    }
  } catch (error) {
    console.error(error);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: target.failureTitle,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }
}
