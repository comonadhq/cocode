import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Crypto from "effect/Crypto";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom, AtomRegistry } from "effect/reactivity";
import { ControlReceipt, UserControlCommand } from "@cocode/contracts/sharedContext";
import * as ManagedRelay from "./managedRelay.ts";
import { createManagedRelaySession, managedRelaySessionAtom } from "./managedRelayState.ts";
import {
  createSharedContextAccountManager,
  querySharedContextAccount,
} from "./sharedContextState.ts";

const userToken = (sub: string, role = "authenticated", aud = "authenticated") => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "none" })}.${encode({ sub, role, aud })}.signature`;
};

const client = (
  query: ManagedRelay.ManagedRelayClient["Service"]["sharedContextQuery"],
  control: ManagedRelay.ManagedRelayClient["Service"]["sharedContextControl"] = () =>
    Effect.die("unused"),
) =>
  ManagedRelay.ManagedRelayClient.of({
    relayUrl: "https://relay.example.test",
    sharedContextQuery: query,
    sharedContextControl: control,
    listEnvironments: () => Effect.die("unused"),
    listDevices: () => Effect.die("unused"),
    createEnvironmentLinkChallenge: () => Effect.die("unused"),
    linkEnvironment: () => Effect.die("unused"),
    unlinkEnvironment: () => Effect.die("unused"),
    getEnvironmentStatus: () => Effect.die("unused"),
    connectEnvironment: () => Effect.die("unused"),
    registerDevice: () => Effect.die("unused"),
    unregisterDevice: () => Effect.die("unused"),
    registerLiveActivity: () => Effect.die("unused"),
    getAgentActivitySnapshot: () => Effect.die("unused"),
    resetTokenCache: Effect.void,
  });

const enabled = Schema.decodeSync(UserControlCommand)({
  _tag: "enable-shared-context",
  limitBytes: 26_214_400,
});
const receipt = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 1,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});

describe("shared context account state", () => {
  it.effect(
    "[control:sc-useronly-client-token] rejects non-user credentials and mismatched subjects before account requests",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let calls = 0;
        for (const token of [
          userToken("account-a", "environment", "cocode-environment"),
          userToken("account-b"),
        ]) {
          const session = createManagedRelaySession({
            accountId: "account-a",
            readClerkToken: async () => token,
          });
          registry.set(managedRelaySessionAtom, session);
          const error = yield* querySharedContextAccount(registry, session, {
            _tag: "overview",
          }).pipe(
            Effect.provideService(
              ManagedRelay.ManagedRelayClient,
              client(() =>
                Effect.sync(() => {
                  calls += 1;
                  return { _tag: "not-enabled" };
                }),
              ),
            ),
            Effect.flip,
          );
          expect(error).toMatchObject({
            _tag: "SharedContextSessionError",
            reason: "sign-in-required",
          });
        }
        expect(calls).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-switch-token-acquisition] rechecks the account after an asynchronous token read",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<string>();
        let calls = 0;
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: () => {
            started.resolve();
            return release.promise;
          },
        });
        registry.set(managedRelaySessionAtom, session);
        const request = yield* querySharedContextAccount(registry, session, {
          _tag: "overview",
        }).pipe(
          Effect.provideService(
            ManagedRelay.ManagedRelayClient,
            client(() =>
              Effect.sync(() => {
                calls += 1;
                return { _tag: "not-enabled" };
              }),
            ),
          ),
          Effect.flip,
          Effect.forkChild,
        );
        yield* Effect.promise(() => started.promise);
        registry.set(managedRelaySessionAtom, null);
        release.resolve(userToken("account-a"));
        expect(yield* Fiber.join(request)).toMatchObject({
          _tag: "SharedContextSessionError",
          reason: "session-changed",
        });
        expect(calls).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-duplicate-client-retry] reuses a failed user intent and clears account state synchronously",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const keys: string[] = [];
        let random = 0;
        const crypto = Crypto.make({
          randomBytes: (size) => new Uint8Array(size).fill(++random),
          digest: (_algorithm, bytes) => Effect.succeed(bytes),
        });
        const relay = client(
          () => Effect.succeed({ _tag: "not-enabled" }),
          (input) => {
            keys.push(input.idempotencyKey);
            return keys.length === 1
              ? Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "relay-unreachable",
                    cause: "lost response",
                  }),
                )
              : Effect.succeed(receipt);
          },
        );
        const runtime = Atom.runtime(
          Layer.mergeAll(
            Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
            Layer.succeed(Crypto.Crypto, crypto),
          ),
        );
        const manager = createSharedContextAccountManager(runtime);
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        registry.set(managedRelaySessionAtom, session);
        const first = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(first._tag).toBe("Failure");
        const retry = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(retry._tag).toBe("Success");
        const next = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(next._tag).toBe("Success");
        expect(keys).toHaveLength(3);
        expect(keys[0]).toBe(keys[1]);
        expect(keys[2]).not.toBe(keys[1]);
        registry.set(managedRelaySessionAtom, null);
        expect(registry.get(manager.viewAtom)).toEqual({ kind: "signed-out" });
      }).pipe(Effect.scoped),
  );
  it.effect(
    "[control:sc-switch-session-fence] rejects an old response after sign-out or an account switch",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        registry.set(managedRelaySessionAtom, session);
        const request = yield* querySharedContextAccount(registry, session, {
          _tag: "overview",
        }).pipe(
          Effect.provideService(
            ManagedRelay.ManagedRelayClient,
            client(() =>
              Effect.promise(async () => {
                started.resolve();
                await release.promise;
                return { _tag: "not-enabled" };
              }),
            ),
          ),
          Effect.flip,
          Effect.forkChild,
        );
        yield* Effect.promise(() => started.promise);
        registry.set(
          managedRelaySessionAtom,
          createManagedRelaySession({
            accountId: "account-b",
            readClerkToken: async () => userToken("account-b"),
          }),
        );
        release.resolve();
        expect(yield* Fiber.join(request)).toMatchObject({
          _tag: "SharedContextSessionError",
          reason: "session-changed",
        });
      }).pipe(Effect.scoped),
  );
});
