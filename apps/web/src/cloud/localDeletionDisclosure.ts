import {
  SharedContextPage,
  managedRelaySessionAtom,
  type ManagedRelaySession,
} from "@cocode/client-runtime/relay";
import { LOCAL_DELETION_NOTICE } from "@cocode/client-runtime/state/projects";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { AccountId, type DeletionScope } from "@cocode/contracts/sharedContext";
import type {
  SharedContextLocalDeletionInput,
  SharedContextLocalDeletionResult,
} from "@cocode/contracts/sharedContextRpc";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg } from "gt-react";

import { requestSharedContextAction } from "../components/settings/sharedContext/sharedContextActionState";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";

const LOCAL_DELETION_QUERY_TIMEOUT_MS = 1_500;
const decodeAccountId = Schema.decodeUnknownOption(AccountId);

export interface ResolvedLocalDeletionDisclosure {
  readonly notice: SharedContextPage.LocalDeletionNotice;
  readonly session: ManagedRelaySession | null;
}

export type LocalDeletionRunner = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: typeof SharedContextLocalDeletionInput.Type;
}) => Promise<AtomCommandResult<SharedContextLocalDeletionResult, unknown>>;

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  if (timeoutMs <= 0)
    return promise.then(
      (value) => value,
      () => null,
    );
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    void promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function scopeKey(scope: DeletionScope): string {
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

function isLocalDeletionResult(value: unknown): value is SharedContextLocalDeletionResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "no-shared-history" || value.kind === "shared-history-retained")
  );
}

export async function queryLocalDeletionDisclosure(input: {
  readonly target: SharedContextPage.LocalDeletionTarget;
  readonly run: LocalDeletionRunner;
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly timeoutMs?: number;
  readonly isCurrent?: () => boolean;
}): Promise<ResolvedLocalDeletionDisclosure> {
  const registry = input.registry ?? appAtomRegistry;
  const startSession = registry.get(managedRelaySessionAtom);
  const startAccountId =
    startSession === null ? null : Option.getOrNull(decodeAccountId(startSession.accountId));
  const rpcInput: typeof SharedContextLocalDeletionInput.Type =
    input.target.kind === "thread"
      ? {
          kind: "thread",
          threadId: input.target.threadId,
          ...(startAccountId === null ? {} : { accountId: startAccountId }),
        }
      : {
          kind: "project",
          projectId: input.target.projectId,
          ...(startAccountId === null ? {} : { accountId: startAccountId }),
        };

  const result =
    typeof input.run === "function"
      ? await raceWithTimeout(
          Promise.resolve()
            .then(() => input.run({ environmentId: input.target.environmentId, input: rpcInput }))
            .catch(() => null),
          input.timeoutMs ?? LOCAL_DELETION_QUERY_TIMEOUT_MS,
        )
      : null;

  // Guard against late or cross-account replies after session or target switch (SCO-S2-LOCALDELETE-TARGET).
  const liveSession = registry.get(managedRelaySessionAtom);
  const liveAccountId =
    liveSession === null ? null : Option.getOrNull(decodeAccountId(liveSession.accountId));
  const stale =
    liveSession !== startSession ||
    liveAccountId !== startAccountId ||
    (input.isCurrent !== undefined && !input.isCurrent());

  const answer: SharedContextPage.LocalDeletionAnswer =
    !stale &&
    result !== null &&
    result !== undefined &&
    result._tag === "Success" &&
    isLocalDeletionResult(result.value)
      ? { kind: "answered", result: result.value }
      : { kind: "unavailable" };

  return {
    notice: SharedContextPage.localDeletionNotice(input.target, answer, liveAccountId),
    session: liveSession,
  };
}

const FALLBACK_NEUTRAL_NOTICE: Extract<
  SharedContextPage.LocalDeletionNotice,
  { readonly kind: "neutral" }
> = {
  kind: "neutral",
  text: mSource(
    msg(
      "Shared history can stay in your account archive. Manage it under Devices and sync, History.",
    ),
  ),
};

export function combineLocalDeletionDisclosures(
  disclosures: ReadonlyArray<ResolvedLocalDeletionDisclosure>,
  registry: AtomRegistry.AtomRegistry = appAtomRegistry,
): ResolvedLocalDeletionDisclosure {
  const liveSession = registry.get(managedRelaySessionAtom);
  if (disclosures.length === 0) {
    return { notice: { kind: "none" }, session: liveSession };
  }
  const uniqueScopes = new Map<string, DeletionScope>();
  let retainedText: string | null = null;
  let neutralText: string | null = null;

  for (const item of disclosures) {
    if (item.notice.kind === "retained") {
      if (item.session === liveSession && liveSession !== null) {
        retainedText ??= item.notice.text;
        for (const scope of item.notice.deleteHistory) {
          uniqueScopes.set(scopeKey(scope), scope);
        }
      } else {
        neutralText ??= FALLBACK_NEUTRAL_NOTICE.text;
      }
    } else if (item.notice.kind === "neutral") {
      neutralText ??= item.notice.text;
    }
  }

  if (retainedText !== null && uniqueScopes.size > 0) {
    return {
      notice: {
        kind: "retained",
        text: retainedText,
        deleteHistory: [...uniqueScopes.values()],
      },
      session: liveSession,
    };
  }
  if (neutralText !== null) {
    return {
      notice: { kind: "neutral", text: neutralText },
      session: liveSession,
    };
  }
  return { notice: { kind: "none" }, session: liveSession };
}

export function applyLocalDeletionNoticeToConfirmMessage(
  confirmationMessage: string,
  notice: SharedContextPage.LocalDeletionNotice,
): string {
  const lines = confirmationMessage.split("\n");
  if (notice.kind === "none") {
    return lines.filter((line) => line !== LOCAL_DELETION_NOTICE).join("\n");
  }
  if (lines.includes(LOCAL_DELETION_NOTICE)) {
    return lines.map((line) => (line === LOCAL_DELETION_NOTICE ? notice.text : line)).join("\n");
  }
  return `${confirmationMessage}\n${notice.text}`;
}

export function localDeletionDisclosureLine(
  notice: SharedContextPage.LocalDeletionNotice,
): ReadonlyArray<string> {
  return notice.kind === "none" ? [] : [notice.text];
}

export function showLocalDeletionToast(input: {
  readonly title: string;
  readonly disclosure: ResolvedLocalDeletionDisclosure;
  readonly omitWhenNone?: boolean;
  readonly registry?: AtomRegistry.AtomRegistry;
}): void {
  const registry = input.registry ?? appAtomRegistry;
  const { notice, session } = input.disclosure;
  if (notice.kind === "none") {
    if (input.omitWhenNone) return;
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: input.title,
      }),
    );
    return;
  }

  if (notice.kind === "neutral") {
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: input.title,
        description: notice.text,
      }),
    );
    return;
  }

  const scopes = notice.deleteHistory;
  const liveSession = registry.get(managedRelaySessionAtom);
  const canDelete = liveSession !== null && liveSession === session && scopes.length > 0;
  if (!canDelete) {
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: input.title,
        description: notice.text,
      }),
    );
    return;
  }

  const openDeletePreview = (scope: DeletionScope, label: string) => {
    const currentSession = registry.get(managedRelaySessionAtom);
    if (currentSession === null || currentSession !== session) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: mSource(msg("Your account changed")),
          description: mSource(msg("Manage shared history under Settings > Shared context.")),
        }),
      );
      return;
    }
    requestSharedContextAction(
      {
        session: currentSession,
        intent: { kind: "delete", label, scope },
        rowKey: `local-delete-followup:${scopeKey(scope)}`,
      },
      registry,
    );
  };

  const actionLabel = (scope: DeletionScope, index: number) => {
    if (scopes.length === 1) return mSource(msg("Delete shared history"));
    return scope._tag === "shared-project"
      ? mSource(msg`Delete shared project ${{ index: index + 1 }}`)
      : mSource(msg`Delete shared history ${{ index: index + 1 }}`);
  };

  const firstScope = scopes[0]!;
  const firstLabel = actionLabel(firstScope, 0);
  const extraActions = scopes.slice(1).map((scope, index) => {
    const label = actionLabel(scope, index + 1);
    return {
      id: scopeKey(scope),
      props: {
        children: label,
        onClick: () => openDeletePreview(scope, label),
      },
    };
  });

  toastManager.add(
    stackedThreadToast({
      type: "success",
      title: input.title,
      description: notice.text,
      actionProps: {
        children: firstLabel,
        onClick: () => openDeletePreview(firstScope, firstLabel),
      },
      data: {
        actionVariant: "destructive-outline",
        ...(extraActions.length > 0
          ? { additionalActions: extraActions, secondaryActionVariant: "destructive-outline" }
          : {}),
      },
    }),
  );
}
