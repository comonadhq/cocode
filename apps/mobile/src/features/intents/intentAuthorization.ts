import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import {
  type SettledAsyncResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { sessionDeniesScope } from "@cocode/client-runtime/state/session";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@cocode/contracts/auth";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export const DEFAULT_INTENT_WAIT_MS = 15_000;

export interface IntentReply {
  readonly ok: boolean;
  readonly message?: string;
}

export type EnvironmentScopeAccess =
  | { readonly status: "granted" }
  | { readonly status: "denied" }
  | { readonly status: "failed" }
  | { readonly status: "expired" };

export function intentExpiredReply(m: MessageResolver): IntentReply {
  return {
    ok: false,
    message: m(msg("That took too long, so CoCode didn't do it. Try again.")),
  };
}

export function intentFailureMessage(error: unknown, m: MessageResolver): string {
  return errorDisplayMessage(error, m) ?? m(msg("CoCode couldn't do that."));
}

export function remainingIntentWaitMs(expiresAt: number | undefined, now = Date.now()): number {
  if (expiresAt === undefined) return DEFAULT_INTENT_WAIT_MS;
  return Math.max(0, expiresAt - now);
}

function classifySessionScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): EnvironmentScopeAccess | null {
  if (result.waiting) return null;
  switch (result._tag) {
    case "Initial":
      return null;
    case "Success":
      return sessionGrantsScope(result.value, scope) ? { status: "granted" } : { status: "denied" };
    case "Failure":
      return sessionDeniesScope(result, scope) ? { status: "denied" } : { status: "failed" };
    default: {
      const unreachable: never = result;
      return unreachable;
    }
  }
}

export function waitForEnvironmentScope(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly sessionAtom: Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly scope: AuthEnvironmentScope;
  readonly expiresAt: number | undefined;
}): Promise<EnvironmentScopeAccess> {
  const timeoutMs = remainingIntentWaitMs(options.expiresAt);
  if (timeoutMs <= 0) return Promise.resolve({ status: "expired" });

  return new Promise((resolve) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;

    const finish = (access: EnvironmentScopeAccess) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      unsubscribe?.();
      resolve(access);
    };

    const unsub = options.registry.subscribe(
      options.sessionAtom,
      (result) => {
        if (options.expiresAt !== undefined && Date.now() >= options.expiresAt) {
          finish({ status: "expired" });
          return;
        }
        const access = classifySessionScope(result, options.scope);
        if (access !== null) finish(access);
      },
      { immediate: true },
    );

    if (settled) {
      unsub();
      return;
    }

    unsubscribe = unsub;
    timeout = setTimeout(() => finish({ status: "expired" }), timeoutMs);
  });
}

export function replyForScopeAccess(
  access: EnvironmentScopeAccess,
  deniedMessage: string,
  m: MessageResolver,
): IntentReply | null {
  switch (access.status) {
    case "granted":
      return null;
    case "denied":
      return { ok: false, message: deniedMessage };
    case "failed":
      return {
        ok: false,
        message: m(msg("CoCode couldn't connect to that environment. Check that it's connected.")),
      };
    case "expired":
      return intentExpiredReply(m);
    default: {
      const unreachable: never = access;
      return unreachable;
    }
  }
}

export async function runScheduledTaskIntent(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly sessionAtom: Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly expiresAt: number | undefined;
  readonly m: MessageResolver;
  readonly execute: () => Promise<
    SettledAsyncResult<{ readonly task: { readonly title: string } }, unknown>
  >;
}): Promise<IntentReply> {
  const access = await waitForEnvironmentScope({
    registry: options.registry,
    sessionAtom: options.sessionAtom,
    scope: AuthOrchestrationOperateScope,
    expiresAt: options.expiresAt,
  });
  const rejection = replyForScopeAccess(
    access,
    options.m(msg("You do not have permission to run scheduled tasks in this environment.")),
    options.m,
  );
  if (rejection !== null) return rejection;
  if (options.expiresAt !== undefined && Date.now() >= options.expiresAt) {
    return intentExpiredReply(options.m);
  }
  const outcome = await options.execute();
  if (outcome._tag === "Failure") {
    return {
      ok: false,
      message: intentFailureMessage(squashAtomCommandFailure(outcome), options.m),
    };
  }
  return {
    ok: true,
    message: options.m(msg`Started ${{ title: outcome.value.task.title }}.`),
  };
}
