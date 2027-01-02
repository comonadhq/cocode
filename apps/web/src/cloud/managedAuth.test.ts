import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { afterEach, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  activateManagedRelayAuthentication,
  deactivateManagedRelayAuthentication,
} from "./managedAuth";

vi.mock("../lib/runtime", () => ({
  runtime: {
    runPromiseExit: vi.fn(),
  },
}));

vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    removeRelayEnvironments: {},
  },
}));

afterEach(() => {
  deactivateManagedRelayAuthentication();
});

describe("managed relay authentication", () => {
  it.effect(
    "clears token access synchronously and never exposes a host-renewal sign-in bearer",
    () =>
      Effect.gen(function* () {
        activateManagedRelayAuthentication("account-1", async () => "account-1-token");
        const session = appAtomRegistry.get(managedRelaySessionAtom);
        expect(session?.accountId).toBe("account-1");
        expect(yield* session!.readClerkToken()).toBe("account-1-token");
        expect(yield* session!.signIn).toEqual(Option.none());

        deactivateManagedRelayAuthentication();
        const cleanup = Promise.reject(new Error("Persistence removal failed.")).catch(
          () => undefined,
        );

        expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
        yield* Effect.promise(() => cleanup);
      }),
  );
});
