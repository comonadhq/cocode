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
import {
  managedEndpointHostname,
  isManagedEndpointHostname,
  managedEndpointTunnelNamePrefix,
  relayOwnsManagedEndpointZone,
} from "./deploymentConfig.ts";

const emptyCloudflareProviders = Layer.effect(Cloudflare.Providers, Provider.collection([]));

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

describe("relayOwnsManagedEndpointZone", () => {
  it("keeps the shared Cloudflare zone owned by production", () => {
    expect(relayOwnsManagedEndpointZone("prod")).toBe(true);
    expect(relayOwnsManagedEndpointZone("dev_julius")).toBe(false);
  });
});

describe("RelayHyperdrive prod-only stage guard", () => {
  it.effect(
    "[control:relay-prod-only-stage] stops non-prod deploys with the prod-only message before provisioning",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          RelayDb.RelayHyperdrive.pipe(
            Effect.provideService(Alchemy.Stack, stackSpec("pr-123")),
            Effect.provide(emptyCloudflareProviders),
            Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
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
          Effect.provide(emptyCloudflareProviders),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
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
  it("keeps the DNS label within the provider limit for long stage names", () => {
    const hostname = managedEndpointHostname(
      "dev_" + "x".repeat(100),
      "example.com",
      "a".repeat(64),
    );

    expect(hostname.split(".")[0]?.length).toBeLessThanOrEqual(63);
    expect(hostname).toMatch(/-a{16}\.example\.com$/);
  });

  it("rejects hostnames outside the relay zone", () => {
    expect(isManagedEndpointHostname("internal.example.net", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("example.com.attacker.test", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("dev-julius.example.com.", "example.com")).toBe(false);
  });
});
