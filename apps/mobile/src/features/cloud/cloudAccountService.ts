import {
  cloudAccountStateAtom,
  createCloudAccountService,
  type CloudAccountSource,
  ManagedRelay,
  type ManagedRelaySessionInput,
  setManagedRelaySession,
} from "@cocode/client-runtime/relay";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { supabaseSessionIdFromAccessToken } from "@cocode/shared/auth";
import * as Effect from "effect/Effect";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getComposerCloudAccountId,
  restoreCloudComposerDrafts,
} from "../../state/use-composer-drafts";
import {
  releaseAgentAwarenessRelayTokenProvider,
  setAgentAwarenessRelayTokenProvider,
  unregisterAgentAwarenessDeviceForCurrentUser,
} from "../agent-awareness/remoteRegistration";
import { removeCloudEnvironments } from "./cloud-drafts";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";
import { relaySessionRestore } from "./relaySessionRestore";

interface SignedInAccount {
  readonly id: string;
  readonly token: string;
}

export interface SupabaseAccountSource extends CloudAccountSource {
  readonly readToken: () => Promise<string | null>;
  readonly readSignIn: NonNullable<ManagedRelaySessionInput["readSignIn"]>;
  readonly takeToken: (accountId: string) => string | null;
}

type AccountListener = Parameters<CloudAccountSource["addListener"]>[0];

export function createSupabaseAccountSource(): SupabaseAccountSource & {
  readonly setTokenReader: (reader: () => Promise<string | null>) => void;
  readonly setFreshTokenReader: (reader: () => Promise<string | null>) => void;
  readonly emit: (account: SignedInAccount | null, authConfirmed: boolean) => void;
} {
  let readToken: () => Promise<string | null> = async () => null;
  let readFreshToken: () => Promise<string | null> = async () => null;
  let signedIn: SignedInAccount | null = null;
  let activeSessionId: string | null = null;
  const departedAccountTokens = new Map<string, string>();
  const listeners = new Set<AccountListener>();
  return {
    setTokenReader(reader) {
      readToken = reader;
    },
    setFreshTokenReader(reader) {
      readFreshToken = reader;
    },
    readToken: () => readToken(),
    readSignIn() {
      const current = signedIn;
      const sessionId = activeSessionId;
      if (current === null || sessionId === null) return null;
      return {
        id: sessionId,
        readToken: async () => {
          const token = await readFreshToken();
          if (token === null) return null;
          if (signedIn?.id !== current.id || activeSessionId !== sessionId) return null;
          return supabaseSessionIdFromAccessToken(token) === sessionId ? token : null;
        },
      };
    },
    takeToken(accountId) {
      const token = departedAccountTokens.get(accountId) ?? null;
      departedAccountTokens.delete(accountId);
      return token;
    },
    emit(account, authConfirmed) {
      if (signedIn !== null && signedIn.id !== account?.id) {
        departedAccountTokens.set(signedIn.id, signedIn.token);
      }
      signedIn = account;
      activeSessionId = account === null ? null : supabaseSessionIdFromAccessToken(account.token);
      const user = account === null ? null : { id: account.id };
      for (const listener of listeners) listener({ user, authConfirmed });
    },
    addListener(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function deactivateCloudRelayAccount(): void {
  relaySessionRestore.forget();
  setAgentAwarenessRelayTokenProvider(null);
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateCloudRelayAccount(
  accountId: string,
  tokenProvider: () => Promise<string | null>,
  readSignIn?: ManagedRelaySessionInput["readSignIn"],
): void {
  setAgentAwarenessRelayTokenProvider(tokenProvider, accountId);
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken: relaySessionRestore.remember(accountId, tokenProvider),
    ...(readSignIn ? { readSignIn } : {}),
  });
}

const clearRelayTokens = ManagedRelay.ManagedRelayClient.pipe(
  Effect.flatMap((client) => client.resetTokenCache),
);

const cleanUpCloudAccount = async (source: SupabaseAccountSource, accountId: string | null) => {
  const token = accountId === null ? null : source.takeToken(accountId);
  const unregister =
    token === null
      ? Effect.void
      : unregisterAgentAwarenessDeviceForCurrentUser(() => Promise.resolve(token));
  const [removal, relayCleanup] = await Promise.all([
    runAtomCommand(appAtomRegistry, removeCloudEnvironments, accountId, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(unregister.pipe(Effect.ensuring(clearRelayTokens))),
    ),
  ]);
  reportAtomCommandResult(relayCleanup, { label: "cloud account cleanup" });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
};

export const cloudAccountService = createCloudAccountService<SupabaseAccountSource>({
  deactivate: deactivateCloudRelayAccount,
  // Detaching is not a sign-out: keep lock-screen activities and the registration.
  detach: () => {
    releaseAgentAwarenessRelayTokenProvider();
    setManagedRelaySession(appAtomRegistry, null);
  },
  onStateChange: (state) => appAtomRegistry.set(cloudAccountStateAtom, state),
  // Restoring drafts must not hold up machines whose token expired while the app was closed.
  onAccountObserved: (accountId, source) =>
    relaySessionRestore.observe(accountId, {
      readClerkToken: () => source.readToken(),
      readSignIn: () => source.readSignIn(),
    }),
  // A not-yet-presented onboarding request belongs to the account that left.
  onSignOutTransition: clearConnectOnboardingRequest,
  cleanUp: ({ source, accountId }) => cleanUpCloudAccount(source, accountId),
  prepare: async ({ source, accountId, isCurrent }) => {
    // Neither waits for the launch to end: the list would show another account's threads, and a
    // quick exit would leave the Live Activity to the background, where iOS creates none.
    const storedAccount = await getComposerCloudAccountId();
    if (storedAccount !== null && storedAccount !== accountId) {
      await cleanUpCloudAccount(source, storedAccount);
    }
    if (!isCurrent()) return;
    await restoreCloudComposerDrafts(accountId);
  },
  activate: ({ source, accountId, isAccountTransition }) => {
    activateCloudRelayAccount(
      accountId,
      () => source.readToken(),
      () => source.readSignIn(),
    );
    // Issued after cleanup so the sheet never lists the previous account's environments.
    if (isAccountTransition) requestConnectOnboarding(accountId);
  },
});
