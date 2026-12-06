import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect, it } from "@effect/vitest";
import * as Alchemy from "alchemy";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as RelayDb from "./db.ts";
import { isManagedEndpointHostname, managedEndpointTunnelNamePrefix } from "./deploymentConfig.ts";

const emptyRelayDeployLayer = Layer.merge(
  Layer.effect(Cloudflare.Providers, Provider.collection([])),
  ConfigProvider.layer(ConfigProvider.fromUnknown({})),
);

function stackSpec(stage: string): Alchemy.StackSpec {
  return {
    name: "CoCodeRelay",
    stage,
    resources: {},
    bindings: {},
    actions: {},
    output: undefined,
  };
}

describe("RelayHyperdrive prod-only stage guard", () => {
  it.effect(
    "[control:relay-prod-only-stage] stops non-prod deploys with the prod-only message before provisioning",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          RelayDb.RelayHyperdrive.pipe(
            Effect.provideService(Alchemy.Stack, stackSpec("pr-123")),
            Effect.provide(emptyRelayDeployLayer),
          ),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(Cause.pretty(exit.cause)).toContain(
            "Relay Postgres is provisioned only for the prod stage (got pr-123).",
          );
        }
      }),
  );

  it.effect("proceeds past the stage guard on prod and retains the production tunnel prefix", () =>
    Effect.gen(function* () {
      expect(managedEndpointTunnelNamePrefix("prod")).toBe("cocoderelay-managedendpoint-prod-");
      const exit = yield* Effect.exit(
        RelayDb.RelayHyperdrive.pipe(
          Effect.provideService(Alchemy.Stack, stackSpec("prod")),
          Effect.provide(emptyRelayDeployLayer),
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const text = Cause.pretty(exit.cause);
        expect(text).not.toContain("provisioned only for the prod stage");
        expect(text).toContain("DATABASE_URL");
      }
    }),
  );
});

describe("managed endpoint names", () => {
  it("rejects hostnames outside the relay zone", () => {
    expect(isManagedEndpointHostname("internal.example.net", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("example.com.attacker.test", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("dev-julius.example.com.", "example.com")).toBe(false);
  });
});
