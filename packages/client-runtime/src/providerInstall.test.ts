import { testProvider } from "../testkit/environmentFixture.ts";
import type { ProviderInstallState } from "@cocode/contracts/providerSetup";
import type { ServerProvider } from "@cocode/contracts/server";
import { expect, it } from "vite-plus/test";

import { providerInstallStep, providerProgram } from "./providerInstall.ts";

it("follows an install by what the environment reports, until it reports the provider", () => {
  const codex = testProvider("codex", {
    enabled: true,
    installed: false,
    checkedAt: "before",
    status: "error",
    auth: { status: "unauthenticated" },
    setup: { canAuthenticate: true, canInstall: true },
  });
  const idle: ProviderInstallState = {
    driver: codex.driver,
    version: null,
    installedVersion: null,
    canRemove: false,
    operationId: null,
    message: null,
    phase: "idle",
    totalBytes: 96_400_000,
    downloadedBytes: 0,
  };
  const step = (installation: ProviderInstallState | null, provider = codex) =>
    providerInstallStep(provider, installation, "Mac mini", "before", new Intl.NumberFormat("en"));

  // Nothing is offered until the environment has answered, as after a dropped connection.
  expect(step(null)).toMatchObject({ kind: "checking" });
  expect(step(idle)).toMatchObject({
    kind: "offer",
    note: "Runs OpenAI's installer, which may also change your shell profile.",
  });
  // CoCode downloads this one into its own folder.
  const chatGpt = { ...codex, runtimePaths: { homePath: "/home/.codex", shadowHomePath: null } };
  expect(step(idle, chatGpt)).toMatchObject({
    note: "Downloads 97 MB to Mac mini.",
  });
  expect(
    step({ ...idle, phase: "downloading", downloadedBytes: 24_100_000, operationId: "one" }),
  ).toMatchObject({ kind: "running", percent: 25, operationId: "one" });
  expect(step({ ...idle, phase: "failed", message: "Disk full." })).toMatchObject({
    kind: "offer",
    retry: true,
    problem: "Disk full.",
  });
  expect(step({ ...idle, phase: "succeeded" })).toMatchObject({ kind: "checking" });
  expect(step({ ...idle, phase: "succeeded" }, { ...codex, installed: true })).toBeNull();
  // Removed again, or never found: the last install doesn't stand in the way of another.
  expect(step({ ...idle, phase: "succeeded" }, { ...codex, checkedAt: "after" })).toMatchObject({
    kind: "offer",
  });
});

it("offers each action for a downloaded program in one place on the provider's page", () => {
  const antigravity = testProvider("antigravity", {
    enabled: true,
    installed: true,
    checkedAt: "now",
    status: "ready",
    auth: { status: "authenticated" },
    setup: { canAuthenticate: true, canInstall: true },
  });
  const behind: ProviderInstallState = {
    driver: antigravity.driver,
    operationId: null,
    downloadedBytes: 0,
    phase: "idle",
    totalBytes: null,
    installedVersion: "1.5.1",
    version: "1.5.22",
    canRemove: true,
    message: null,
  };
  const program = (
    provider: ServerProvider,
    installation: ProviderInstallState,
    updateOffered = false,
  ) =>
    providerProgram(
      provider,
      {},
      installation,
      { enabled: true, updateOffered },
      new Intl.NumberFormat("en"),
    );

  expect(program(antigravity, behind)).toMatchObject({
    action: "Update Antigravity",
    canRemove: true,
  });
  expect(program(antigravity, behind, true)).toMatchObject({ action: null, canRemove: true });
  // That it is installed goes without saying: the page has its version.
  expect(program(antigravity, { ...behind, installedVersion: "1.5.22" })).toMatchObject({
    status: null,
    action: "Reinstall Antigravity",
  });
  // Signing in offers the install. What a broken download left behind can still be removed.
  const missing: ServerProvider = { ...antigravity, installed: false, status: "error" };
  const broken: ProviderInstallState = { ...behind, phase: "failed", installedVersion: null };
  expect(program(missing, broken)).toMatchObject({ action: null, canRemove: true, problem: null });
  expect(program(missing, { ...broken, canRemove: false })).toBeNull();
});
