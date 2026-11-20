import { type ManagedPolicyDocument, SERVER_EXIT_CODE_MANAGED_POLICY } from "@cocode/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Runtime from "effect/Runtime";

import * as EnvironmentAuthPolicy from "../auth/EnvironmentAuthPolicy.ts";
import * as ManagedLimits from "./managedLimits.ts";

const desktopAndLocal = {
  document: {
    schemaVersion: 1 as const,
    organization: "Example Corp",
    limits: { clients: ["desktop", "local-browser"] },
  } satisfies ManagedPolicyDocument,
};

it.effect(
  "[control:policy-bind-loopback] binds only the loopback address it approved when remote clients are not allowed",
  () =>
    Effect.gen(function* () {
      const bind = (
        host: string | undefined,
        policy: { readonly document: ManagedPolicyDocument | undefined } = desktopAndLocal,
      ) =>
        ManagedLimits.checkServerReachability(policy, {
          authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy({ mode: "web", host }),
          host,
          tailscaleServeEnabled: false,
        });
      assert.equal(
        (yield* bind("0.0.0.0").pipe(Effect.flip)).message,
        "Example Corp's policy does not allow remote clients, so the server cannot listen on 0.0.0.0.",
      );
      for (const host of ["", "127.office.example", "127.0.0.1e0"]) {
        const error = yield* bind(host).pipe(Effect.flip);
        assert.include(error.message, "does not allow remote clients", host);
      }
      for (const [host, address] of [
        [undefined, "127.0.0.1"],
        ["localhost", "127.0.0.1"],
        ["127.0.0.2", "127.0.0.2"],
        ["[::1]", "::1"],
      ] as const) {
        assert.equal(yield* bind(host), address);
      }
      const service = yield* ManagedLimits.checkServerReachability(desktopAndLocal, {
        authPolicy: "remote-reachable",
        host: "0.0.0.0",
        tailscaleServeEnabled: false,
        privateNetworkOnly: true,
      }).pipe(Effect.flip);
      assert.include(service.message, "set COCODE_HOST=127.0.0.1 in its service.env");
      const serve = yield* ManagedLimits.checkServerReachability(desktopAndLocal, {
        authPolicy: "loopback-browser",
        host: undefined,
        tailscaleServeEnabled: true,
      }).pipe(Effect.flip);
      assert.include(serve.message, "so Tailscale Serve cannot be turned on");
      assert.equal(yield* bind("localhost", { document: undefined }), "localhost");
      assert.equal(yield* bind(undefined, { document: undefined }), "127.0.0.1");
    }),
);

it.effect(
  "refuses a desktop server that the policy leaves out with the managed policy exit code",
  () =>
    Effect.gen(function* () {
      const refused = yield* ManagedLimits.checkServerReachability(
        {
          document: {
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { clients: ["local-browser", "remote"] },
          },
        },
        {
          authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy({
            mode: "desktop",
            host: "127.0.0.1",
          }),
          host: "127.0.0.1",
          tailscaleServeEnabled: false,
        },
      ).pipe(Effect.flip);
      assert.equal(refused.message, "Example Corp's policy does not allow the desktop app.");
      assert.equal(Runtime.getErrorExitCode(refused), SERVER_EXIT_CODE_MANAGED_POLICY);
    }),
);
