import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { afterEach, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  activateManagedRelayAuthentication,
  createSupabaseAccountSource,
  deactivateManagedRelayAuthentication,
  managedRelayAccountService,
} from "./managedAuth";

vi.mock("../lib/runtime", () => ({
  runtime: {
    runPromiseExit: vi.fn(async () => Exit.void),
  },
}));

vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    removeRelayEnvironments: { label: "remove-relay-environments", run: () => Effect.void },
  },
}));

function fakeSupabaseJwt(sessionId: string, suffix = "sig"): string {
  const header = Base64Url.encode(JSON.stringify({ alg: "ES256", typ: "JWT" }));
  const payload = Base64Url.encode(JSON.stringify({ sub: "account-1", session_id: sessionId }));
  return `${header}.${payload}.${suffix}`;
}

afterEach(() => {
  deactivateManagedRelayAuthentication();
});

describe("managed relay authentication", () => {
  it("clears all token access synchronously before account cleanup can fail", async () => {
    activateManagedRelayAuthentication("account-1", async () => "account-1-token");
    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1");
    const token = await Effect.fromNullishOr(appAtomRegistry.get(managedRelaySessionAtom)).pipe(
      Effect.flatMap((session) => session.readClerkToken()),
      Effect.runPromise,
    );
    expect(token).toBe("account-1-token");

    deactivateManagedRelayAuthentication();
    const cleanup = Promise.reject(new Error("Persistence removal failed.")).catch(() => undefined);

    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
    await cleanup;
  });

  it.effect(
    "wires Supabase sign-in id and fresh token proofs through production relay activation",
    () =>
      Effect.gen(function* () {
        const source = createSupabaseAccountSource();
        const initialToken = fakeSupabaseJwt("sess-1", "initial");
        const refreshedToken = fakeSupabaseJwt("sess-1", "fresh");
        const wrongSessionToken = fakeSupabaseJwt("sess-2", "other");
        let freshToken: string | null = refreshedToken;
        source.setTokenReader(async () => initialToken);
        source.setFreshTokenReader(async () => freshToken);

        using _detach = { [Symbol.dispose]: managedRelayAccountService.attach(source) };
        source.emit({ id: "account-1", accessToken: initialToken }, true);

        yield* Effect.promise(() =>
          vi.waitFor(() =>
            expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
          ),
        );
        const relaySession = appAtomRegistry.get(managedRelaySessionAtom)!;
        const signIn = yield* relaySession.signIn;
        expect(Option.isSome(signIn)).toBe(true);
        if (Option.isNone(signIn)) return;
        expect(signIn.value.id).toBe("sess-1");

        const live = yield* signIn.value.proveLive;
        expect(live).toEqual(Option.some(refreshedToken));

        // A token minted for a different session never proves the original sign-in.
        freshToken = wrongSessionToken;
        expect(yield* signIn.value.proveLive).toEqual(Option.none());

        // After sign-out, a previously obtained proof reader also returns none.
        freshToken = refreshedToken;
        source.emit(null, true);
        expect(yield* signIn.value.proveLive).toEqual(Option.none());
      }),
  );
});
