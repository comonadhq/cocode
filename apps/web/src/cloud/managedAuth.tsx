import {
  type CloudAccountSource,
  cloudAccountStateAtom,
  createCloudAccountService,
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
import { useEffect, useState, type ReactNode } from "react";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useAuth } from "../auth/AuthProvider";

export function deactivateManagedRelayAuthentication(): void {
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateManagedRelayAuthentication(
  accountId: string,
  readClerkToken: () => Promise<string | null>,
  readSignIn?: ManagedRelaySessionInput["readSignIn"],
): void {
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
    ...(readSignIn ? { readSignIn } : {}),
  });
}

type TokenReader = () => Promise<string | null>;
type AccountListener = Parameters<CloudAccountSource["addListener"]>[0];

interface SignedInSupabaseSession {
  readonly accountId: string;
  readonly sessionId: string;
}

export function createSupabaseAccountSource() {
  let readToken: TokenReader = async () => null;
  let readFreshToken: TokenReader = async () => null;
  let activeSignIn: SignedInSupabaseSession | null = null;
  const listeners = new Set<AccountListener>();
  return {
    readToken: () => readToken(),
    readSignIn(): ReturnType<NonNullable<ManagedRelaySessionInput["readSignIn"]>> {
      const current = activeSignIn;
      if (current === null) return null;
      return {
        id: current.sessionId,
        readToken: async () => {
          const token = await readFreshToken();
          if (token === null) return null;
          if (
            activeSignIn?.accountId !== current.accountId ||
            activeSignIn.sessionId !== current.sessionId
          ) {
            return null;
          }
          return supabaseSessionIdFromAccessToken(token) === current.sessionId ? token : null;
        },
      };
    },
    setTokenReader(reader: TokenReader) {
      readToken = reader;
    },
    setFreshTokenReader(reader: TokenReader) {
      readFreshToken = reader;
    },
    emit(
      user: { readonly id: string; readonly accessToken?: string | null } | null,
      authConfirmed: boolean,
    ) {
      const sessionId =
        user?.accessToken != null ? supabaseSessionIdFromAccessToken(user.accessToken) : null;
      activeSignIn = user !== null && sessionId !== null ? { accountId: user.id, sessionId } : null;
      for (const listener of listeners) {
        listener({ user: user === null ? null : { id: user.id }, authConfirmed });
      }
    },
    addListener(listener: AccountListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// A failed route removal fails the switch, so the next account never activates over the old routes.
async function cleanUpManagedRelayAccount(): Promise<void> {
  const [removal, tokenReset] = await Promise.all([
    runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
  ]);
  reportAtomCommandResult(tokenReset, { label: "cloud account cleanup" });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
}

export const managedRelayAccountService = createCloudAccountService<
  ReturnType<typeof createSupabaseAccountSource>
>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  onStateChange: (state) => appAtomRegistry.set(cloudAccountStateAtom, state),
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ source, accountId }) =>
    activateManagedRelayAuthentication(accountId, source.readToken, source.readSignIn),
});

export const retryCloudAccountActivation = managedRelayAccountService.retry;

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  const { authConfirmed, getToken, isLoaded, refreshToken, session } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const [source] = useState(createSupabaseAccountSource);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Gives the account source the current Supabase token readers.
  useEffect(() => {
    source.setTokenReader(getToken);
    source.setFreshTokenReader(refreshToken);
  }, [getToken, refreshToken, source]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Attaches the account source to the managed relay account service for the provider's lifetime.
  useEffect(() => managedRelayAccountService.attach(source), [source]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Pushes the loaded Supabase account to the managed relay account service.
  useEffect(() => {
    if (!isLoaded) return;
    source.emit(
      session ? { id: session.user.id, accessToken: session.access_token } : null,
      authConfirmed,
    );
  }, [authConfirmed, isLoaded, session, source]);

  return children;
}
