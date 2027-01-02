// oxlint-disable effecttsgo/node-builtin-import -- release smoke inspects packaged files directly.
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import ts from "typescript-legacy";

import serverPackageJson from "../apps/server/package.json" with { type: "json" };
import { resolveTaggedSourceVersion } from "./lib/tagged-source-version.ts";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

const workspaceFiles = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "apps/mobile/package.json",
  "apps/mobile/modules/cocode-highlights/package.json",
  "apps/mobile/modules/cocode-source-text/package.json",
  "apps/mobile/modules/cocode-review-diff/package.json",
  "apps/mobile/modules/cocode-terminal/package.json",
  "apps/mobile/modules/cocode-zstd/package.json",
  "infra/relay/package.json",
  "oxlint-plugin-cocode/package.json",
  "packages/audio-cpp/package.json",
  "packages/client-runtime/package.json",
  "packages/contracts/package.json",
  "packages/shared/package.json",
  "packages/ssh/package.json",
  "packages/tailscale/package.json",
  "packages/terminal-ghostty/package.json",
  "packages/provider-core/package.json",
  "packages/provider-testing/package.json",
  "packages/provider-pi/package.json",
  "packages/provider-acp/package.json",
  "packages/provider-acp-registry/package.json",
  "packages/provider-copilot/package.json",
  "packages/provider-cursor/package.json",
  "packages/provider-fx/package.json",
  "packages/provider-grok/package.json",
  "packages/provider-kiro/package.json",
  "packages/provider-muse/package.json",
  "packages/provider-opencode/package.json",
  "packages/issue-tracker-jira/package.json",
  "packages/issue-tracker-linear/package.json",
  "packages/secret-provider-core/package.json",
  "packages/secret-provider-definitions/package.json",
  "packages/secret-provider-onepassword/package.json",
  "packages/source-control-azure-devops/package.json",
  "packages/source-control-bitbucket/package.json",
  "packages/source-control-bitbucket-data-center/package.json",
  "packages/source-control-core/package.json",
  "packages/source-control-cursor-origin/package.json",
  "packages/source-control-definitions/package.json",
  "packages/source-control-forgejo/package.json",
  "packages/source-control-gitcafe/package.json",
  "packages/source-control-github/package.json",
  "packages/source-control-gitlab/package.json",
  "packages/source-control-tanstack-source/package.json",
  "packages/source-control-testing/package.json",
  "packages/effect-acp/package.json",
  "packages/effect-codex-app-server/package.json",
  "scripts/package.json",
] as const;

function copyWorkspaceManifestFixture(targetRoot: string): void {
  for (const relativePath of workspaceFiles) {
    const sourcePath = NodePath.resolve(repoRoot, relativePath);
    const destinationPath = NodePath.resolve(targetRoot, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(destinationPath), { recursive: true });
    NodeFS.cpSync(sourcePath, destinationPath);
  }

  // Fork tarballs that file: dependencies install from.
  for (const forks of ["apps/mobile/deps", "apps/web/deps"]) {
    const source = NodePath.resolve(repoRoot, forks);
    if (NodeFS.existsSync(source)) {
      NodeFS.cpSync(source, NodePath.resolve(targetRoot, forks), { recursive: true });
    }
  }

  const patchesDirectory = NodePath.resolve(repoRoot, "patches");
  if (NodeFS.existsSync(patchesDirectory)) {
    NodeFS.cpSync(patchesDirectory, NodePath.resolve(targetRoot, "patches"), { recursive: true });
  }
}

function writeMacManifestFixtures(targetRoot: string): { arm64Path: string; x64Path: string } {
  const assetDirectory = NodePath.resolve(targetRoot, "release-assets");
  NodeFS.mkdirSync(assetDirectory, { recursive: true });

  const arm64Path = NodePath.resolve(assetDirectory, "latest-mac.yml");
  const x64Path = NodePath.resolve(assetDirectory, "latest-mac-x64.yml");

  NodeFS.writeFileSync(
    arm64Path,
    `version: 9.9.9-smoke.0
files:
  - url: CoCode-9.9.9-smoke.0-arm64.zip
    sha512: arm64zip
    size: 125621344
  - url: CoCode-9.9.9-smoke.0-arm64.dmg
    sha512: arm64dmg
    size: 131754935
path: CoCode-9.9.9-smoke.0-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-08T10:32:14.587Z'
`,
  );

  NodeFS.writeFileSync(
    x64Path,
    `version: 9.9.9-smoke.0
files:
  - url: CoCode-9.9.9-smoke.0-x64.zip
    sha512: x64zip
    size: 132000112
  - url: CoCode-9.9.9-smoke.0-x64.dmg
    sha512: x64dmg
    size: 138148807
path: CoCode-9.9.9-smoke.0-x64.zip
sha512: x64zip
releaseDate: '2026-03-08T10:36:07.540Z'
`,
  );

  return { arm64Path, x64Path };
}

function assertContains(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) {
    throw new Error(message);
  }
}

function assertPackageVersion(path: string, version: string): void {
  const packageJson = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
    readonly version?: unknown;
  };

  if (packageJson.version !== version) {
    throw new Error(`Expected ${path} to have version ${version}.`);
  }
}

const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-release-smoke-"));

try {
  const releaseHandler = NodePath.resolve(repoRoot, "apps/web/api/releases.ts");
  const configPath = ts.findConfigFile(NodePath.dirname(releaseHandler), ts.sys.fileExists);
  if (configPath === undefined) {
    throw new Error("The hosted release handler has no TypeScript project.");
  }
  const project = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  if (
    project === undefined ||
    project.errors.length > 0 ||
    project.fileNames.length !== 1 ||
    NodePath.normalize(project.fileNames[0] ?? "") !== releaseHandler
  ) {
    throw new Error(
      `The hosted release handler must be the only compiler root. Found ${project?.fileNames.length ?? 0} roots in ${configPath}.`,
    );
  }
  Effect.runSync(
    Console.log("[control:release-feed-compiler-root] Hosted release handler selected."),
  );

  copyWorkspaceManifestFixture(tempRoot);

  NodeChildProcess.execFileSync(
    process.execPath,
    [
      NodePath.resolve(repoRoot, "scripts/update-release-package-versions.ts"),
      "9.9.9-smoke.0",
      "--root",
      tempRoot,
    ],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  NodeChildProcess.execFileSync("vp", ["install", "--lockfile-only", "--ignore-scripts"], {
    cwd: tempRoot,
    stdio: "inherit",
  });

  const lockfile = NodeFS.readFileSync(NodePath.resolve(tempRoot, "pnpm-lock.yaml"), "utf8");
  assertContains(lockfile, "lockfileVersion:", "Expected pnpm-lock.yaml to be regenerated.");

  for (const relativePath of [
    "apps/server/package.json",
    "apps/desktop/package.json",
    "apps/web/package.json",
    "packages/contracts/package.json",
  ]) {
    assertPackageVersion(NodePath.resolve(tempRoot, relativePath), "9.9.9-smoke.0");
  }

  const { arm64Path, x64Path } = writeMacManifestFixtures(tempRoot);
  NodeChildProcess.execFileSync(
    process.execPath,
    [
      NodePath.resolve(repoRoot, "scripts/merge-update-manifests.ts"),
      "--platform",
      "mac",
      arm64Path,
      x64Path,
    ],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  const mergedManifest = NodeFS.readFileSync(arm64Path, "utf8");
  assertContains(
    mergedManifest,
    "CoCode-9.9.9-smoke.0-arm64.zip",
    "Merged manifest is missing the arm64 asset.",
  );
  assertContains(
    mergedManifest,
    "CoCode-9.9.9-smoke.0-x64.zip",
    "Merged manifest is missing the x64 asset.",
  );

  NodeChildProcess.execFileSync(
    process.execPath,
    [NodePath.resolve(repoRoot, "apps/server/scripts/cli.ts"), "build-exe"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  const executable = NodePath.resolve(
    repoRoot,
    "apps/server/dist-exe",
    Effect.runSync(HostProcess.Platform) === "win32" ? "cocode.exe" : "cocode",
  );
  const version = NodeChildProcess.execFileSync(executable, ["--version"], {
    cwd: tempRoot,
    encoding: "utf8",
  }).trim();
  const expectedVersion = resolveTaggedSourceVersion(
    repoRoot,
    serverPackageJson.version,
    Effect.runSync(HostProcess.Environment).APP_VERSION,
  );
  if (version !== `cocode v${expectedVersion}`) {
    throw new Error(`Expected the CLI executable to report v${expectedVersion}, got ${version}.`);
  }
  Effect.runSync(Console.log(`[control:release-cli-executable] ${version}`));

  Effect.runSync(Console.log("[control:int-release-peers] Release smoke checks passed."));
} finally {
  NodeFS.rmSync(tempRoot, { recursive: true, force: true });
}
