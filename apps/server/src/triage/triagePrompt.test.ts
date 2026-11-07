// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import {
  buildTriageContext,
  buildTriageLaunchPrompt,
  type TriageContextInput,
  TRIAGE_PLAYBOOK,
} from "./triagePrompt.ts";

it("stays byte-identical to .github/triage/PLAYBOOK.md", () => {
  // Older releases fetch the repository playbook.
  const canonicalPath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/triage/PLAYBOOK.md",
  );
  assert.equal(TRIAGE_PLAYBOOK, NodeFS.readFileSync(canonicalPath, "utf8"));
});

it("launch prompt stays a single argv-safe line naming the prompt file", () => {
  // Windows .cmd shims cannot carry multiline argv.
  const launch = buildTriageLaunchPrompt(
    String.raw`C:\Users\a b\.cocode\userdata\triage\x\prompt.md`,
  );
  assert.notInclude(launch, "\n");
  assert.include(launch, String.raw`C:\Users\a b\.cocode\userdata\triage\x\prompt.md`);
  assert.isBelow(launch.length, 1_000);
});

it("context file labels the CLI version as the CLI's, not the user's build", () => {
  const context = buildTriageContext({
    ...contextInput,
    entry: { kind: "cli", cliVersion: "0.0.42", launchedAs: "npx @comonad/cocode triage" },
    server: "running (pid 42, http://127.0.0.1:3773, version 0.0.43-nightly.20260923.2173)",
  });
  assert.notInclude(context, "Installed version");
  assert.notInclude(context, "Release tag");
  assert.include(context, "- Triage CLI version: 0.0.42 (");
  assert.include(context, "version 0.0.43-nightly.20260923.2173");
  assert.notInclude(context, "runs inside CoCode");
});

it("in-app context warns the agent off its own server and points at the clone in progress", () => {
  const context = buildTriageContext({
    ...contextInput,
    entry: { kind: "app", client: "CoCode Desktop version 0.1.1 on macos" },
    server: "running (pid 42, version 0.1.1); this session runs inside it",
    sourceClone: {
      _tag: "cloning",
      directory: "/home/u/.cocode/source/abc123",
      ref: "v0.1.1",
      commit: "abc123",
      serverVersion: "0.1.1",
    },
  });
  assert.notInclude(context, "Triage CLI version");
  assert.include(context, "- Started from: CoCode Desktop version 0.1.1 on macos (");
  assert.include(context, "## This session runs inside CoCode");
  assert.include(context, "/home/u/.cocode/source/abc123  (v0.1.1, commit abc123)");
  assert.include(context, "Wait for it instead of\ncloning again.");
});

const contextInput = {
  generatedAt: "2026-09-24T00:00:00.000Z",
  os: "linux x64 (7.2.0)",
  nodeVersion: "v26.8.2",
  paths: {
    stateDir: "/home/u/.cocode/userdata",
    dbPath: "/home/u/.cocode/userdata/state.sqlite",
    settingsPath: "/home/u/.cocode/userdata/settings.json",
    logsDir: "/home/u/.cocode/userdata/logs",
    serviceLogPath: "/home/u/.cocode/userdata/logs/boot-service.log",
    desktopBackendLogGlob: "/home/u/.cocode/userdata/logs/server-child*.log*",
    relayClientLogPath: "/home/u/.cocode/userdata/logs/relay-client.ndjson",
    serverTracePath: "/home/u/.cocode/userdata/logs/server.trace.ndjson",
    providerEventLogPath: "/home/u/.cocode/userdata/logs/provider/events.log",
    terminalLogsDir: "/home/u/.cocode/userdata/logs/terminals",
    providerStatusCacheDir: "/home/u/.cocode/caches",
    secretsDir: "/home/u/.cocode/userdata/secrets",
    sourceCacheDir: "/home/u/.cocode/source",
  },
} satisfies Omit<TriageContextInput, "entry" | "server">;
