import { SharedContextPage } from "@cocode/client-runtime/relay";
import { LOCAL_DELETION_NOTICE } from "@cocode/client-runtime/state/projects";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { AccountId, DeletionScope } from "@cocode/contracts/sharedContext";
import type {
  SharedContextLocalDeletionInput,
  SharedContextLocalDeletionResult,
} from "@cocode/contracts/sharedContextRpc";

import { mSource, msg, type M } from "gt-react-native";

import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";

export const LOCAL_DELETION_QUERY_TIMEOUT_MS = 1_500;

export interface LocalDeletionDisclosurePorts {
  readonly query: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: typeof SharedContextLocalDeletionInput.Type;
  }) => Promise<AtomCommandResult<SharedContextLocalDeletionResult, unknown>>;
  readonly getActiveAccountId: () => AccountId | null;
  readonly isCurrent?: () => boolean;
  readonly timeoutMs?: number;
}

export interface LocalDeletionDisclosureResolution {
  readonly notice: SharedContextPage.LocalDeletionNotice;
  readonly accountId: AccountId | null;
  readonly stale: boolean;
}

function deletionScopeKey(scope: DeletionScope): string {
  switch (scope._tag) {
    case "thread-history":
      return `thread:${scope.environmentId}:${scope.threadId}`;
    case "shared-project":
      return `project:${scope.sharedProjectId}`;
    case "account-archive":
      return "account-archive";
    case "record":
      return `record:${scope.recordId}`;
    case "source-units":
      return `source-units:${scope.sourceUnitIds.join(",")}`;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
}

async function queryWithTimeout<T>(work: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function resolveLocalDeletionDisclosure(
  target: SharedContextPage.LocalDeletionTarget,
  ports: LocalDeletionDisclosurePorts,
): Promise<LocalDeletionDisclosureResolution> {
  const startedAccountId = ports.getActiveAccountId();
  if (ports.isCurrent?.() === false) {
    return {
      notice: SharedContextPage.localDeletionNotice(
        target,
        { kind: "unavailable" },
        startedAccountId,
      ),
      accountId: startedAccountId,
      stale: true,
    };
  }

  const input: typeof SharedContextLocalDeletionInput.Type =
    target.kind === "thread"
      ? {
          kind: "thread",
          threadId: target.threadId,
          ...(startedAccountId === null ? {} : { accountId: startedAccountId }),
        }
      : {
          kind: "project",
          projectId: target.projectId,
          ...(startedAccountId === null ? {} : { accountId: startedAccountId }),
        };

  const result = await queryWithTimeout(
    () => ports.query({ environmentId: target.environmentId, input }),
    ports.timeoutMs ?? LOCAL_DELETION_QUERY_TIMEOUT_MS,
  );

  const activeAccountId = ports.getActiveAccountId();
  if (ports.isCurrent?.() === false || activeAccountId !== startedAccountId) {
    return {
      notice: SharedContextPage.localDeletionNotice(
        target,
        { kind: "unavailable" },
        activeAccountId,
      ),
      accountId: activeAccountId,
      stale: true,
    };
  }

  const answer: SharedContextPage.LocalDeletionAnswer =
    result !== null && result._tag === "Success"
      ? { kind: "answered", result: result.value }
      : { kind: "unavailable" };

  return {
    notice: SharedContextPage.localDeletionNotice(target, answer, activeAccountId),
    accountId: activeAccountId,
    stale: false,
  };
}

export async function resolveMultiTargetLocalDeletionDisclosure(
  targets: ReadonlyArray<SharedContextPage.LocalDeletionTarget>,
  ports: LocalDeletionDisclosurePorts,
): Promise<LocalDeletionDisclosureResolution> {
  const startedAccountId = ports.getActiveAccountId();
  if (targets.length === 0) {
    return { notice: { kind: "none" }, accountId: startedAccountId, stale: false };
  }
  const results = await Promise.all(
    targets.map((target) => resolveLocalDeletionDisclosure(target, ports)),
  );
  const activeAccountId = ports.getActiveAccountId();
  if (
    ports.isCurrent?.() === false ||
    activeAccountId !== startedAccountId ||
    results.some((entry) => entry.stale || entry.accountId !== activeAccountId)
  ) {
    return {
      notice: SharedContextPage.localDeletionNotice(
        targets[0]!,
        { kind: "unavailable" },
        activeAccountId,
      ),
      accountId: activeAccountId,
      stale: true,
    };
  }

  const retainedScopes: Array<DeletionScope> = [];
  const seenScopeKeys = new Set<string>();
  let retainedText: string | null = null;
  let neutralNotice: Extract<
    SharedContextPage.LocalDeletionNotice,
    { readonly kind: "neutral" }
  > | null = null;

  for (const entry of results) {
    if (entry.notice.kind === "retained") {
      retainedText ??= entry.notice.text;
      for (const scope of entry.notice.deleteHistory) {
        const key = deletionScopeKey(scope);
        if (!seenScopeKeys.has(key)) {
          seenScopeKeys.add(key);
          retainedScopes.push(scope);
        }
      }
    } else if (entry.notice.kind === "neutral") {
      neutralNotice ??= entry.notice;
    }
  }

  if (retainedText !== null && retainedScopes.length > 0) {
    return {
      notice: { kind: "retained", text: retainedText, deleteHistory: retainedScopes },
      accountId: activeAccountId,
      stale: false,
    };
  }
  if (neutralNotice !== null) {
    return { notice: neutralNotice, accountId: activeAccountId, stale: false };
  }
  return { notice: { kind: "none" }, accountId: activeAccountId, stale: false };
}

export function formatThreadDeletionMessage(
  threadTitle: string,
  notice: SharedContextPage.LocalDeletionNotice,
  resolve: M = mSource,
): string {
  const base = resolve(
    msg`“${{ threadTitle }}” will be permanently deleted, including its terminal history.`,
  );
  return notice.kind === "none" ? base : `${base}\n${notice.text}`;
}

export function applyLocalDeletionDisclosureToProjectMessage(
  confirmationMessage: string,
  notice: SharedContextPage.LocalDeletionNotice,
): string {
  const lines = confirmationMessage.split("\n").flatMap((line) => {
    if (line !== LOCAL_DELETION_NOTICE) return [line];
    return notice.kind === "none" ? [] : [notice.text];
  });
  return lines.join("\n");
}

export function presentRetainedHistoryFollowUp(
  input: {
    readonly notice: SharedContextPage.LocalDeletionNotice;
    readonly accountId: AccountId | null;
    readonly getActiveAccountId: () => AccountId | null;
    readonly confirm: (request: ConfirmDialogRequest) => void;
    readonly openPreview: (request: {
      readonly accountId: AccountId;
      readonly scopes: ReadonlyArray<DeletionScope>;
    }) => void;
  },
  resolve: M = mSource,
): boolean {
  if (input.notice.kind !== "retained" || input.notice.deleteHistory.length === 0) return false;
  if (input.accountId === null || input.getActiveAccountId() !== input.accountId) return false;
  const accountId = input.accountId;
  const scopes = input.notice.deleteHistory;
  input.confirm({
    title: resolve(msg("Shared history kept")),
    message: resolve(
      msg`${{ notice: input.notice.text }} Review a deletion preview to remove it from your account archive.`,
    ),
    cancelText: resolve(msg("Keep shared history")),
    confirmText: resolve(msg("Review deletion")),
    destructive: true,
    onConfirm: () => {
      if (input.getActiveAccountId() !== accountId) return;
      input.openPreview({ accountId, scopes });
    },
  });
  return true;
}
