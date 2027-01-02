import {
  type CloudAccountState,
  ManagedRelay,
  managedRelaySessionAtom,
} from "@cocode/client-runtime/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { afterEach, vi } from "vite-plus/test";

import { launchIsSettled } from "../../lib/launchSettled";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getComposerCloudAccountId,
  restoreCloudComposerDrafts,
} from "../../state/use-composer-drafts";
import { setAgentAwarenessRelayTokenProvider } from "../agent-awareness/remoteRegistration";
import { removeCloudEnvironments } from "./cloud-drafts";
import { requestConnectOnboarding } from "./connectOnboarding";
import {
  activateCloudRelayAccount,
  cloudAccountService,
  createSupabaseAccountSource,
  deactivateCloudRelayAccount,
} from "./cloudAccountService";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));

vi.mock("./supabaseAuth", () => ({
  SupabaseAuthProvider: (props: { readonly children?: unknown }) => props.children,
  useAuth: vi.fn(),
}));

interface RelayJob {
  readonly operation: Effect.Effect<void, never, ManagedRelay.ManagedRelayClient>;
  readonly resolve: (exit: Exit.Exit<void>) => void;
}

const relay = vi.hoisted(() => ({
  effects: new Array<string>(),
  submit: (_job: RelayJob): void => undefined,
}));

vi.mock("../../lib/runtime", () => ({
  runtime: {
    runPromiseExit: (operation: RelayJob["operation"]) =>
      new Promise<Exit.Exit<void>>((resolve) => relay.submit({ operation, resolve })),
  },
}));

vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    removeRelayEnvironments: {},
  },
}));

vi.mock("expo-secure-store", () => ({
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  deleteItemAsync: vi.fn(async () => undefined),
}));

vi.mock("./cloud-drafts", () => ({
  removeCloudEnvironments: { label: "remove-cloud-environments", run: vi.fn(() => Effect.void) },
}));
vi.mock("./connectOnboarding", () => ({
  clearConnectOnboardingRequest: vi.fn(),
  requestConnectOnboarding: vi.fn(),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerCloudAccountId: vi.fn(async () => null),
  restoreCloudComposerDrafts: vi.fn(async () => undefined),
}));

vi.mock("./publicConfig", () => ({
  resolveCloudPublicConfig: vi.fn(() => ({
    supabase: { url: null, publishableKey: null },
    relay: { url: null },
  })),
}));

vi.mock("../agent-awareness/remoteRegistration", () => ({
  releaseAgentAwarenessRelayTokenProvider: vi.fn(),
  setAgentAwarenessRelayTokenProvider: vi.fn(),
  unregisterAgentAwarenessDeviceForCurrentUser: (readToken: () => Promise<string | null>) =>
    Effect.promise(readToken).pipe(
      Effect.map((token) => {
        relay.effects.push(`unregister with ${token}`);
      }),
    ),
}));

const relayClientTest = Layer.mock(ManagedRelay.ManagedRelayClient, {
  relayUrl: "https://relay.example.test",
  resetTokenCache: Effect.sync(() => {
    relay.effects.push("clear relay tokens");
  }),
});

const watchRelayCleanup = Effect.map(Queue.unbounded<RelayJob>(), (jobs) => {
  relay.submit = (job) => void Queue.offerUnsafe(jobs, job);
  return Effect.gen(function* () {
    const { operation, resolve } = yield* Queue.take(jobs);
    resolve(yield* Effect.exit(operation));
    return relay.effects.splice(0);
  }).pipe(Effect.provide(relayClientTest));
});

const stateIs = (state: CloudAccountState["_tag"]) =>
  Effect.promise(() => vi.waitFor(() => expect(cloudAccountService.getState()._tag).toBe(state)));

afterEach(() => {
  deactivateCloudRelayAccount();
  vi.clearAllMocks();
});

describe("CloudAuthProvider relay account isolation", () => {
  it("clears relay and agent-awareness credentials before cleanup can fail", async () => {
    const tokenProvider = async () => "account-1-token";
    activateCloudRelayAccount("account-1", tokenProvider);
    expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1");

    deactivateCloudRelayAccount();
    const cleanup = Promise.reject(new Error("Persistence removal failed.")).catch(() => undefined);

    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
    expect(vi.mocked(setAgentAwarenessRelayTokenProvider)).toHaveBeenLastCalledWith(null);
    await cleanup;
  });
});

describe("cloudAccountService", () => {
  it.effect("wires Supabase sign-in id and fresh token proofs during mobile relay activation", () =>
    Effect.gen(function* () {
      const fakeJwt = (sessionId: string, suffix: string) =>
        [
          Base64Url.encode(JSON.stringify({ alg: "ES256", typ: "JWT" })),
          Base64Url.encode(JSON.stringify({ sub: "account-1", session_id: sessionId })),
          suffix,
        ].join(".");
      const initialToken = fakeJwt("mobile-sess-1", "initial");
      const refreshedToken = fakeJwt("mobile-sess-1", "fresh");
      let freshToken: string | null = refreshedToken;
      const source = createSupabaseAccountSource();
      source.setTokenReader(async () => initialToken);
      source.setFreshTokenReader(async () => freshToken);
      using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

      source.emit({ id: "account-1", token: initialToken }, true);
      yield* Effect.promise(() =>
        vi.waitFor(() =>
          expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
        ),
      );

      const relaySession = appAtomRegistry.get(managedRelaySessionAtom)!;
      const signIn = yield* relaySession.signIn;
      expect(Option.isSome(signIn)).toBe(true);
      if (Option.isNone(signIn)) return;
      expect(signIn.value.id).toBe("mobile-sess-1");
      expect(yield* signIn.value.proveLive).toEqual(Option.some(refreshedToken));

      freshToken = fakeJwt("mobile-sess-2", "other");
      expect(yield* signIn.value.proveLive).toEqual(Option.none());
    }),
  );

  it("activates the signed-in account once its drafts are restored", async () => {
    const source = createSupabaseAccountSource();
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    source.emit({ id: "account-1", token: "token-1" }, true);
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
    expect(vi.mocked(restoreCloudComposerDrafts)).toHaveBeenCalledWith("account-1");
    // The first loaded session is not a fresh sign-in.
    expect(vi.mocked(requestConnectOnboarding)).not.toHaveBeenCalled();
  });

  it("retries an activation whose draft restore failed on the next emission", async () => {
    const source = createSupabaseAccountSource();
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };
    vi.mocked(restoreCloudComposerDrafts).mockRejectedValueOnce(new Error("Storage busy."));

    source.emit({ id: "account-1", token: "token-1" }, true);
    await vi.waitFor(() => expect(cloudAccountService.getState()._tag).toBe("Failed"));
    expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();

    source.emit({ id: "account-1", token: "token-1" }, true);
    await vi.waitFor(() =>
      expect(appAtomRegistry.get(managedRelaySessionAtom)?.accountId).toBe("account-1"),
    );
  });

  it("removes another account's machines during the launch, before the list shows them", async () => {
    vi.mocked(getComposerCloudAccountId).mockResolvedValueOnce("account-1");
    vi.mocked(removeCloudEnvironments.run).mockReturnValueOnce(Effect.void);
    relay.submit = ({ resolve }) => resolve(Exit.void);
    const source = createSupabaseAccountSource();
    using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };

    const activated = Promise.withResolvers<void>();
    using _session = {
      [Symbol.dispose]: appAtomRegistry.subscribe(managedRelaySessionAtom, (session) => {
        if (session?.accountId === "account-2") activated.resolve();
      }),
    };

    // Nothing in this test ends the launch.
    source.emit({ id: "account-2", token: "token-2" }, true);
    await activated.promise;
    expect(launchIsSettled()).toBe(false);
    expect(vi.mocked(removeCloudEnvironments.run).mock.calls[0]?.[1]).toBe("account-1");
  });
});

describe("cloud account cleanup", () => {
  const accountB = { id: "account-b", token: "b-token" };
  const restored = async () => undefined;
  const removed = Effect.void;

  it.effect.each([
    { when: "it signs out", restore: restored, state: "Active", removal: removed, next: null },
    {
      when: "it signs out after its activation failed",
      restore: () => Promise.reject(new Error("Storage busy.")),
      state: "Failed",
      removal: removed,
      next: null,
    },
    {
      when: "it signs out while its activation runs",
      restore: (signedOut: Promise<void>) => signedOut,
      state: "Activating",
      removal: removed,
      next: null,
    },
    {
      when: "another account replaces it",
      restore: restored,
      state: "Active",
      removal: removed,
      next: accountB,
    },
    {
      when: "its environments cannot be removed",
      restore: restored,
      state: "Active",
      removal: Effect.die(new Error("Storage is full.")),
      next: null,
    },
  ] as const)(
    "[control:profile-unregister-token] unregisters with the last token of the account that left when $when",
    ({ restore, state, removal, next }) =>
      Effect.gen(function* () {
        const relayCleanup = yield* watchRelayCleanup;
        const source = createSupabaseAccountSource();
        using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };
        const signedOut = Promise.withResolvers<void>();
        vi.mocked(restoreCloudComposerDrafts).mockImplementation(() => restore(signedOut.promise));
        vi.mocked(removeCloudEnvironments.run).mockReturnValueOnce(removal);

        for (const token of ["a-launch-token", "a-refreshed-token"]) {
          source.setTokenReader(async () => token);
          source.emit({ id: "account-a", token }, true);
          yield* stateIs(state);
        }
        source.setTokenReader(async () => next?.token ?? null);
        source.emit(next, true);
        signedOut.resolve();

        expect(yield* relayCleanup).toEqual([
          "unregister with a-refreshed-token",
          "clear relay tokens",
        ]);
      }),
  );

  it.effect("fails an account switch until the old environments are removed", () =>
    Effect.gen(function* () {
      const relayCleanup = yield* watchRelayCleanup;
      const source = createSupabaseAccountSource();
      using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };
      vi.mocked(restoreCloudComposerDrafts).mockImplementation(restored);
      vi.mocked(removeCloudEnvironments.run).mockReturnValueOnce(
        Effect.die(new Error("Storage is full.")),
      );

      source.emit({ id: "account-a", token: "a-token" }, true);
      yield* stateIs("Active");
      source.emit(accountB, true);
      const failedCleanup = yield* relayCleanup;
      yield* stateIs("Failed");
      source.emit(accountB, true);
      const retriedCleanup = yield* relayCleanup;
      yield* stateIs("Active");

      expect([failedCleanup, retriedCleanup]).toEqual([
        ["unregister with a-token", "clear relay tokens"],
        ["clear relay tokens"],
      ]);
    }),
  );

  it.effect("keeps the new token when the same account returns before its cleanup starts", () =>
    Effect.gen(function* () {
      const relayCleanup = yield* watchRelayCleanup;
      const source = createSupabaseAccountSource();
      using _detach = { [Symbol.dispose]: cloudAccountService.attach(source) };
      vi.mocked(restoreCloudComposerDrafts).mockImplementation(restored);

      source.emit({ id: "account-a", token: "first-token" }, true);
      yield* stateIs("Active");
      source.emit(null, true);
      source.emit({ id: "account-a", token: "second-token" }, true);
      const firstCleanup = yield* relayCleanup;
      yield* stateIs("Active");
      source.emit(null, true);

      expect([firstCleanup, yield* relayCleanup]).toEqual([
        ["unregister with first-token", "clear relay tokens"],
        ["unregister with second-token", "clear relay tokens"],
      ]);
    }),
  );
});
