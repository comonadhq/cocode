import { BRAND_RELEASES_URL } from "@cocode/shared/brand";
import { CLI_RELEASE_BASE_URL_ENV } from "@cocode/shared/cliRelease";
import * as SshTunnel from "@cocode/ssh/tunnel";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { resolveDesktopSshCliRunner } from "./DesktopSshEnvironment.ts";

const packaged = {
  isDevelopment: false,
  devRemoteCoCodeServerEntryPath: Option.none(),
  appVersion: "1.2.3",
};

it.effect("[control:ssh-release-mirror] reads the current configured release mirror", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = {};
    const runner = Effect.sync(() => resolveDesktopSshCliRunner(packaged, env));
    const beforeDiscovery = SshTunnel.buildRemoteCoCodeRunnerScript(yield* runner);
    expect(beforeDiscovery).toContain(`COCODE_RELEASE_BASE_URL='${BRAND_RELEASES_URL}/download'`);
    env[CLI_RELEASE_BASE_URL_ENV] = " https://mirror.example.invalid/cocode/ ";
    const afterDiscovery = SshTunnel.buildRemoteCoCodeRunnerScript(yield* runner);
    expect(afterDiscovery).toContain(
      "COCODE_RELEASE_BASE_URL='https://mirror.example.invalid/cocode'",
    );
  }),
);

it("keeps the CoCode release origin for an invalid mirror", () => {
  const runner = resolveDesktopSshCliRunner(packaged, {
    [CLI_RELEASE_BASE_URL_ENV]: "ftp://mirror.example.invalid/cocode",
  });
  expect(SshTunnel.buildRemoteCoCodeRunnerScript(runner)).toContain(
    `COCODE_RELEASE_BASE_URL='${BRAND_RELEASES_URL}/download'`,
  );
});

it("starts the configured development runner while a mirror is set", () => {
  const runner = resolveDesktopSshCliRunner(
    {
      ...packaged,
      isDevelopment: true,
      devRemoteCoCodeServerEntryPath: Option.some("/fixture/server/bin.mjs"),
    },
    { [CLI_RELEASE_BASE_URL_ENV]: "https://mirror.example.invalid/cocode" },
  );
  const script = SshTunnel.buildRemoteCoCodeRunnerScript(runner);
  expect(script).toContain("COCODE_NODE_SCRIPT_PATH='/fixture/server/bin.mjs'");
  expect(script).toContain("COCODE_ARCHIVE_VERSION=''");
});
