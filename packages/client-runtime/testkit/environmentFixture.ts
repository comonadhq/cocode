import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@cocode/contracts/server";
import * as Option from "effect/Option";
import { PrimaryConnectionTarget } from "../src/connection/model.ts";
import type { EnvironmentPresentation } from "../src/connection/presentation.ts";
import { makeDefaultServerConfig } from "./FakeHost.ts";

export const testConfig = (environmentId: EnvironmentId, overrides: Partial<ServerConfig> = {}) =>
  makeDefaultServerConfig(
    {
      environmentId,
      label: environmentId,
      serverVersion: "0.0.0-test",
      platform: { os: "darwin", arch: "arm64", machine: "desktop" },
      capabilities: { repositoryIdentity: true },
    },
    overrides,
  );

export const connectedPresentation = (
  environmentId: EnvironmentId,
  serverConfig: EnvironmentPresentation["serverConfig"] = null,
): EnvironmentPresentation => ({
  entry: {
    enabled: true,
    profile: Option.none(),
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
      httpBaseUrl: "http://localhost",
      wsBaseUrl: "ws://localhost",
    }),
  },
  connection: { phase: "connected", error: null, traceId: null },
  refusedRouteIds: [],
  serverConfig,
});

export const testProvider = (
  driver: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  driver: ProviderDriverKind.make(driver),
  instanceId: ProviderInstanceId.make(driver),
  enabled: true,
  installed: true,
  version: null,
  checkedAt: "2026-12-01T00:00:00Z",
  status: "ready",
  auth: { status: "authenticated" },
  models: [],
  skills: [],
  slashCommands: [],
  ...overrides,
});
