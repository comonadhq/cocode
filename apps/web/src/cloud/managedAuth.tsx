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

function createSupabaseAccountSource() {
  let readToken: TokenReader = async () => null;
  const listeners = new Set<AccountListener>();
  return {
    readToken: () => readToken(),
    setTokenReader(reader: TokenReader) {
      readToken = reader;
    },
    emit(user: { readonly id: string } | null, authConfirmed: boolean) {
      for (const listener of listeners) listener({ user, authConfirmed });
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

const managedRelayAccountService = createCloudAccountService<
  ReturnType<typeof createSupabaseAccountSource>
>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  onStateChange: (state) => appAtomRegistry.set(cloudAccountStateAtom, state),
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ source, accountId }) =>
    activateManagedRelayAuthentication(accountId, source.readToken),
});

export const retryCloudAccountActivation = managedRelayAccountService.retry;

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  const { authConfirmed, getToken, isLoaded, session } = useAuth({
    treatPendingAsSignedOut: false,
  });
  const [source] = useState(createSupabaseAccountSource);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Gives the account source the current Supabase token reader.
  useEffect(() => source.setTokenReader(getToken), [getToken, source]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Attaches the account source to the managed relay account service for the provider's lifetime.
  useEffect(() => managedRelayAccountService.attach(source), [source]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Pushes the loaded Supabase account to the managed relay account service.
  useEffect(() => {
    if (!isLoaded) return;
    source.emit(session ? { id: session.user.id } : null, authConfirmed);
  }, [authConfirmed, isLoaded, session, source]);

  return children;
}
