import * as Atom from "effect/reactivity/Atom";

import { reportAtomCommandResult, settlePromise } from "../state/runtime.ts";

/**
 * The slice of a Clerk instance the account service needs. Clerk emits on
 * every resource change (token refreshes, profile edits), so the service
 * dedupes emissions down to account changes.
 */
export interface CloudAccountSource {
  readonly addListener: (
    listener: (resources: {
      readonly client?:
        | {
            readonly id?: string | null | undefined;
            readonly signedInSessions?: ReadonlyArray<unknown> | undefined;
          }
        | null
        | undefined;
      readonly user?: { readonly id: string } | null | undefined;
      readonly authConfirmed?: boolean | undefined;
    }) => void,
  ) => () => void;
}

/**
 * Clerk's load status cannot prove its API answered: offline it emits an
 * id-less client, a failed launch fetch emits a "client_init" placeholder
 * built from the session cookie, and Expo's resource cache starts empty with a
 * "client_DUMMY_ID" placeholder. Only a real /v1/client response has an id.
 */
const PLACEHOLDER_CLIENT_IDS = new Set(["client_init", "client_DUMMY_ID"]);
const isClientFromClerkApi = (
  client: { readonly id?: string | null | undefined } | null | undefined,
) => Boolean(client?.id) && !PLACEHOLDER_CLIENT_IDS.has(client?.id ?? "");

interface CloudAccountSignIn {
  readonly _tag: "SignIn";
  readonly accountId: string;
  /** Signed-in account being replaced; its data is removed before activation. */
  readonly switchFromAccountId: string | null;
  readonly isAccountTransition: boolean;
}

export type CloudAccountStep =
  | { readonly _tag: "None" }
  | {
      readonly _tag: "SignOut";
      /** Account whose data is removed; null removes data of any account. */
      readonly previousAccountId: string | null;
      readonly isAccountTransition: boolean;
    }
  | CloudAccountSignIn;

/**
 * `previous` is undefined until Clerk's first emission. A first emission that
 * is signed out still cleans up, so data left by an account that signed out
 * while the app was closed does not linger. The service only plans that step
 * once Clerk's API has confirmed the sign-out.
 */
function planCloudAccountStep(
  previous: string | null | undefined,
  next: string | null,
): CloudAccountStep {
  if (previous === next) return { _tag: "None" };
  const isAccountTransition = previous !== undefined;
  if (next === null) {
    return { _tag: "SignOut", previousAccountId: previous ?? null, isAccountTransition };
  }
  return {
    _tag: "SignIn",
    accountId: next,
    switchFromAccountId: previous ?? null,
    isAccountTransition,
  };
}

export interface CloudAccountHandlers<S extends CloudAccountSource> {
  /** Synchronously drops every credential so nothing reads the old account during cleanup. */
  readonly deactivate: () => void;
  readonly cleanUp: (input: {
    readonly source: S;
    readonly accountId: string | null;
  }) => Promise<void>;
  /** Async work that must finish before the session is visible (draft restore etc.). */
  readonly prepare?: (input: {
    readonly source: S;
    readonly accountId: string;
    readonly isCurrent: () => boolean;
  }) => Promise<void>;
  readonly activate: (input: {
    readonly source: S;
    readonly accountId: string;
    readonly isAccountTransition: boolean;
  }) => void;
  readonly onSignOutTransition?: () => void;
  /** Runs at once for every signed-in account the source names, before any cleanup or restore. */
  readonly onAccountObserved?: (accountId: string, source: S) => void;
  /** Releases credentials when the service stops observing a Clerk instance. */
  readonly detach: () => void;
  /** Runs on every state change. Each client writes the state to `cloudAccountStateAtom`. */
  readonly onStateChange: (state: CloudAccountState) => void;
}

export type CloudAccountState =
  | { readonly _tag: "Unobserved" }
  | { readonly _tag: "SignedOut" }
  | { readonly _tag: "Activating"; readonly accountId: string }
  | { readonly _tag: "Active"; readonly accountId: string }
  /**
   * Activation rejected. The next emission for the same account retries the
   * original step, so a transient failure recovers on Clerk's next resource
   * change (token refreshes emit regularly) without re-requesting onboarding.
   */
  | {
      readonly _tag: "Failed";
      readonly accountId: string;
      readonly step: CloudAccountSignIn;
    };

const unobserved: CloudAccountState = { _tag: "Unobserved" };

export const cloudAccountStateAtom = Atom.make<CloudAccountState>(unobserved).pipe(
  Atom.keepAlive,
  Atom.withLabel("cloud-account:state"),
);

export interface CloudAccountService<S extends CloudAccountSource> {
  /**
   * Observes `source` until the returned function runs. Attaching while another
   * source is attached detaches that one first.
   */
  readonly attach: (source: S) => () => void;
  readonly getState: () => CloudAccountState;
  /** Runs the failed activation again. Does nothing in any other state. */
  readonly retry: () => void;
}

export function createCloudAccountService<S extends CloudAccountSource>(
  handlers: CloudAccountHandlers<S>,
): CloudAccountService<S> {
  let attached: { readonly source: S; readonly unsubscribe: () => void } | null = null;
  let state: CloudAccountState = unobserved;
  // Bumped on every account change so a superseded activation never applies.
  let generation = 0;
  let tail: Promise<void> = Promise.resolve();

  const changeState = (next: CloudAccountState) => {
    state = next;
    handlers.onStateChange(next);
  };

  const enqueue = (label: string, operation: () => Promise<void>) => {
    const run = tail.then(operation, operation);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    void settlePromise(() => run).then((result) => reportAtomCommandResult(result, { label }));
  };

  const observedAccount = (): string | null | undefined => {
    switch (state._tag) {
      case "Unobserved":
        return undefined;
      case "SignedOut":
        return null;
      default:
        return state.accountId;
    }
  };

  const activate = (source: S, step: CloudAccountSignIn) => {
    const activation = generation;
    const isCurrent = () => activation === generation;
    changeState({ _tag: "Activating", accountId: step.accountId });
    if (step.switchFromAccountId !== null) handlers.deactivate();
    enqueue("cloud account activation", async () => {
      try {
        if (step.switchFromAccountId !== null) {
          await handlers.cleanUp({ source, accountId: step.switchFromAccountId });
        }
        if (!isCurrent()) return;
        await handlers.prepare?.({ source, accountId: step.accountId, isCurrent });
      } catch (error) {
        if (isCurrent()) {
          changeState({ _tag: "Failed", accountId: step.accountId, step });
        }
        throw error;
      }
      if (!isCurrent()) return;
      changeState({ _tag: "Active", accountId: step.accountId });
      handlers.activate({
        source,
        accountId: step.accountId,
        isAccountTransition: step.isAccountTransition,
      });
    });
  };

  const retry = () => {
    if (attached === null || state._tag !== "Failed") return;
    generation += 1;
    activate(attached.source, state.step);
  };

  const observe = (source: S, next: string | null) => {
    if (next !== null) handlers.onAccountObserved?.(next, source);
    const previousState = state;
    if (previousState._tag === "Failed" && previousState.accountId === next) {
      retry();
      return;
    }
    const step = planCloudAccountStep(observedAccount(), next);
    if (step._tag === "None") return;
    generation += 1;

    if (step._tag === "SignOut") {
      changeState({ _tag: "SignedOut" });
      if (step.isAccountTransition) handlers.onSignOutTransition?.();
      handlers.deactivate();
      enqueue("cloud account cleanup", () =>
        handlers.cleanUp({ source, accountId: step.previousAccountId }),
      );
      return;
    }

    activate(source, step);
  };

  const detach = () => {
    if (!attached) return;
    attached.unsubscribe();
    attached = null;
    generation += 1;
    changeState(unobserved);
    handlers.detach();
  };

  return {
    attach(source) {
      detach();
      const current = {
        source,
        unsubscribe: source.addListener((resources) => {
          // Clerk reports `user: undefined` until it loads; pending sessions
          // still carry a user and count as signed in.
          if (resources.user === undefined) return;
          const next = resources.user?.id ?? null;
          // An unreachable auth service at launch looks signed out; stay unobserved
          // until it confirms the sign-out, so saved environments survive offline starts.
          // A client that loads later emits before one of its sessions is selected.
          const confirmedSignOut =
            resources.authConfirmed !== undefined
              ? resources.authConfirmed
              : isClientFromClerkApi(resources.client) &&
                !resources.client?.signedInSessions?.length;
          if (next === null && state._tag === "Unobserved" && !confirmedSignOut) {
            return;
          }
          observe(source, next);
        }),
      };
      attached = current;
      return () => {
        if (attached === current) detach();
      };
    },
    getState: () => state,
    retry,
  };
}
