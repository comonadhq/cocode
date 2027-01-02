import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const persistence = NodePath.join(root, "apps/server/src/persistence");

const INSTALLED = [
  {
    id: 77,
    name: "McpClientGrantMetadata",
    sha256: "a266317a52fc307c3f6a5203271b1c32f092f47251c53fe66180fe1d9c660eb0",
  },
  {
    id: 78,
    name: "McpRefreshGeneration",
    sha256: "734cf1d98e1fe6424f97a0437293ecbb39b0d7dad29a338cbc041b7553770fea",
  },
  {
    id: 79,
    name: "SharedContext",
    sha256: "b917a3d748e5aa4c0cc2dfca2005ca5981381f92bb09fd0e4f2153ceaad0cfbd",
  },
  {
    id: 80,
    name: "SharedContextCaptureHeaders",
    sha256: "a34638ae0ec34fb94948ec5d932a3181242a7917f5ae0692a080cc581288df66",
  },
  {
    id: 81,
    name: "RepairBooleanSettledOverride",
    sha256: "d3b6994b456bc0175c8b6cc7591a58b42cbc380b9cec6772566ee0c25ffc78ba",
  },
  {
    id: 82,
    name: "DropOrchestrationEventCorrelationIndex",
    sha256: "1e3ea9860ce115e460d6c65d55bbe4572cd122d09aca48baeb3bfcb0f8b775c2",
  },
  {
    id: 83,
    name: "DelegatedRecoveryIndexes",
    sha256: "f6af752f08608a7a4502df53fdef448fb001d4db98e721af2c9b12e701cf6916",
  },
  {
    id: 84,
    name: "ScheduledTaskThreadMode",
    sha256: "6f6fe4a40d3fe470a479c398ae88ad9c0f1d587bc75ae31f65f0d606368a6d3b",
  },
  {
    id: 85,
    name: "ProjectionMessageSearchText",
    sha256: "945a6b2ef11dd3064a7c85e64da68c8d19bbcbd99e53ce27bd474bc9e7957cf0",
  },
  {
    id: 86,
    name: "TurnItemConversationIndex",
    sha256: "63691e3e46b398cb6e493f4f5299d951c21fd562c91c03807a55df02f44e5236",
  },
  {
    id: 87,
    name: "CommandReadIndexes",
    sha256: "44048a04590d3abf5b9ab4c523ab7dc3ea11ea83ba907c86c81090ce2ef71a95",
  },
  {
    id: 88,
    name: "LastExecutedRunIndex",
    sha256: "fd445b7bf252761de1625a204efbca8b320bbdf20aab8ffc0a63caf18e3152ac",
  },
  {
    id: 89,
    name: "TurnItemCounts",
    sha256: "1db8336f165aa340f10f5f8e75ca113e415f51ddc5ba4d661213ed177045c6cc",
  },
  {
    id: 90,
    name: "QueuedTurnInputIndex",
    sha256: "267d48778f31742be4c0cdebef8b73f9062c02bf638a254ef36c4b899f25cfec",
  },
  {
    id: 91,
    name: "ProjectionProjectsCustomTitle",
    sha256: "ec6cd081d855cad74086a95f33fae43414ff2026320a5bc97d4937a11be78afd",
  },
  {
    id: 92,
    name: "TurnItemTypeStatusIndex",
    sha256: "7697a1515d16c4e5ffa8c14676e32cdbba46fa57ad851100afb7772409711627",
  },
  {
    id: 93,
    name: "ShellThreadReadIndexes",
    sha256: "b44a9d6580c5f1da59ef65e7936dba496583069e36e4bff864fa028be5f9fa27",
  },
] as const;

const ROUND7_INSTALLED = [
  {
    id: 94,
    name: "RepairStaleTitleRegeneration",
    sha256: "38f58a3e53a03ec19268e445fcb9202a2c974912d36d5bc37493a72888ac5daf",
  },
  {
    id: 95,
    name: "IssueTrackerBindings",
    sha256: "c30bcd9e38377d50d833ed4cad9860f40df137366fa401c657f98382161d2b45",
  },
  {
    id: 96,
    name: "QueuedTurnInputIndexJsonValid",
    sha256: "80fd1a59c195f33d59f6feb419c62c9494f13e73fbd533e5d06c45d4c0294a2d",
  },
  {
    id: 97,
    name: "TurnItemMessageOrdinalIndex",
    sha256: "d2540346d09dcbf482ae66e80afef850b08ffa215961d9c403d4dd4d7727f8b3",
  },
  {
    id: 98,
    name: "TurnItemInlineWorkOutput",
    sha256: "a173306faaadb4404323e68173cdd8e5588900fe0b16cc49510237ece509fbbc",
  },
  {
    id: 99,
    name: "ActiveShellIndexIndexes",
    sha256: "8e8cc8a49f9e12d8cf6a5dfb63d2d0cb3228d2dbfc8116008646ae9ec832edf6",
  },
  {
    id: 100,
    name: "RepairLegacyModelSelectionOptions",
    sha256: "ad5a6403cbd18b2412995ffd65b870fd2f00efb8aee628d6b7020d753b75bc4c",
  },
] as const;

const ROUND7_OPERATIONS = [
  { id: 101, name: "BackgroundRecoveryIndexes" },
  { id: 102, name: "TurnStartReadIndexes" },
  { id: 103, name: "DelegatedTaskReadIndexes" },
  { id: 104, name: "ThreadItemCounts" },
  { id: 105, name: "ProviderTurnAttemptIndex" },
] as const;

const ENTRY =
  /\[\s*(?<id>\d+),\s*"(?<name>\w+)",\s*(?:Migration\d+|Effect\.andThen\(Migration\d+, \w+\)|\(\)\s*=>\s*import\("\.\/Migrations\/\d+_\w+\.ts"\)|async\s*\(\)\s*=>\s*\{[\s\S]*?\n\s*\}),?\s*\],/g;

function readRegistry(source: string) {
  return Array.from(source.matchAll(ENTRY), ({ groups }) => ({
    id: Number(groups?.id),
    name: groups?.name ?? "",
  }));
}

function registryProblems(source: string) {
  const entries = readRegistry(source);
  const problems: Array<string> = [];
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (previous !== undefined && entry.id <= previous.id) {
      problems.push(`id ${entry.id} does not follow id ${previous.id}`);
    }
  });
  for (const installed of INSTALLED) {
    const found = entries.find((entry) => entry.id === installed.id);
    if (found?.name !== installed.name) {
      problems.push(`id ${installed.id} must stay ${installed.name}, found ${found?.name}`);
    }
    const moved = entries.find(
      (entry) => entry.name === installed.name && entry.id !== installed.id,
    );
    if (moved !== undefined) problems.push(`${installed.name} moved to id ${moved.id}`);
  }
  return problems;
}

const importStatement = /^import (?:[^;]*?from )?"[^"]+";\n/gm;
const migrationBodySha256 = (file: string) =>
  NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(file, "utf8").replace(importStatement, ""))
    .digest("hex");

const registrySource = NodeFS.readFileSync(NodePath.join(persistence, "Migrations.ts"), "utf8");

describe("installed migration identities", () => {
  it("[control:post-140-migration-identities] preserves the installed registry and files through 137", () => {
    const entries = readRegistry(registrySource);
    const installed = entries.filter(({ id }) => id <= 137);
    expect(installed.map(({ id }) => id)).toEqual(
      Array.from({ length: 137 }, (_, index) => index + 1),
    );
    const digest = NodeCrypto.createHash("sha256");
    for (const { id, name } of installed) {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      digest.update(`${id}:${name}:${migrationBodySha256(file)}\n`);
    }
    expect(digest.digest("hex")).toBe(
      "bda09600617d3e1d5f52af1eea0b91d3117230328218b44d166b44446aafd624",
    );
    expect(entries.filter(({ id }) => id >= 131 && id <= 132)).toEqual([
      { id: 131, name: "DropCommandReceiptSequenceIndex" },
      { id: 132, name: "StripStoredToolOutputImageBytes" },
    ]);
  });

  it("[control:int-migrations-installed-identities] keeps ids 77 to 93 and rejects an overwrite", () => {
    expect(readRegistry(registrySource).slice(0, 93)).toEqual(
      Array.from({ length: 93 }, (_, index) => ({
        id: index + 1,
        name: expect.stringMatching(/^\w+$/),
      })),
    );
    expect(registryProblems(registrySource)).toEqual([]);

    const overwritten = registrySource.replace(
      '[79, "SharedContext", () => import("./Migrations/079_SharedContext.ts")]',
      '[79, "DelegatedRecoveryIndexes", () => import("./Migrations/079_SharedContext.ts")]',
    );
    expect(registryProblems(overwritten)).toEqual([
      "id 79 must stay SharedContext, found DelegatedRecoveryIndexes",
      "DelegatedRecoveryIndexes moved to id 79",
    ]);

    const renumbered = registrySource.replace(
      /\[\s*80,\s*"SharedContextCaptureHeaders",\s*\(\)\s*=>\s*import\("\.\/Migrations\/080_SharedContextCaptureHeaders\.ts"\),?\s*\],/,
      '[81, "SharedContextCaptureHeaders", () => import("./Migrations/081_RepairBooleanSettledOverride.ts")],',
    );
    expect(registryProblems(renumbered)).toEqual([
      "id 81 does not follow id 81",
      "id 80 must stay SharedContextCaptureHeaders, found undefined",
      "SharedContextCaptureHeaders moved to id 81",
      "id 81 must stay RepairBooleanSettledOverride, found SharedContextCaptureHeaders",
    ]);
  });

  it("[control:int-migrations-installed-files] keeps the installed migration files byte for byte", () => {
    const digests = INSTALLED.map(({ id, name }) => {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      return {
        id,
        sha256: NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex"),
      };
    });
    expect(digests).toEqual(INSTALLED.map(({ id, sha256 }) => ({ id, sha256 })));
  });

  it("[control:int7-migration-ids] keeps ids 94 to 100 and places the round 7 operations at 101 to 105", () => {
    expect(readRegistry(registrySource).filter(({ id }) => id >= 94 && id <= 105)).toEqual([
      ...ROUND7_INSTALLED.map(({ id, name }) => ({ id, name })),
      ...ROUND7_OPERATIONS,
    ]);
    const digests = ROUND7_INSTALLED.map(({ id, name }) => ({
      id,
      sha256: NodeCrypto.createHash("sha256")
        .update(
          NodeFS.readFileSync(
            NodePath.join(persistence, "Migrations", `${String(id).padStart(3, "0")}_${name}.ts`),
          ),
        )
        .digest("hex"),
    }));
    expect(digests).toEqual(ROUND7_INSTALLED.map(({ id, sha256 }) => ({ id, sha256 })));
  });

  it("[control:auth-connect-migration-id] places Connect device trust at 106, after every round 7 id", () => {
    const connectEntry = readRegistry(registrySource).find(({ id }) => id === 106);
    expect(connectEntry).toEqual({ id: 106, name: "AuthConnectDevices" });
    const file = NodePath.join(persistence, "Migrations", "106_AuthConnectDevices.ts");
    expect(NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex")).toBe(
      "912009b26b28b8b9b9a8212a4759b9155f6dda99444697949a200a42ce4b7be7",
    );
  });

  it("[control:int8-migration-ids] places round 8 upstream migrations at 107 to 113, after 106", () => {
    expect(readRegistry(registrySource).filter(({ id }) => id >= 107 && id <= 113)).toEqual([
      { id: 107, name: "IssueTrackerAdditionalScopes" },
      { id: 108, name: "ProjectionProjectsTrackedFolders" },
      { id: 109, name: "TaskFolders" },
      { id: 110, name: "WorktreePathKeyIndex" },
      { id: 111, name: "DeferredSlashCommandIndex" },
      { id: 112, name: "IssueTrackerAccounts" },
      { id: 113, name: "Workflows" },
    ]);
  });

  it("[control:int9-migration-ids] places round 9 upstream migrations at 114 to 123, after 113", () => {
    expect(readRegistry(registrySource).filter(({ id }) => id >= 114 && id <= 123)).toEqual([
      { id: 114, name: "SupersededRunAttemptIndex" },
      { id: 115, name: "LayoutCommandApprovals" },
      { id: 116, name: "WorkflowSkippedRuns" },
      { id: 117, name: "WorkflowRunIndexes" },
      { id: 118, name: "WorkflowRunTags" },
      { id: 119, name: "ForkHistoryMembership" },
      { id: 120, name: "WorkflowMailSender" },
      { id: 121, name: "WorkflowPools" },
      { id: 122, name: "WorkflowRunSubject" },
      { id: 123, name: "PeerLinkReachabilityErrors" },
    ]);
  });

  it("[control:v17-sync-migration-ids] preserves installed ids 1 to 139 and appends v0.1.17 operations at 140 to 173", () => {
    const entries = readRegistry(registrySource);
    const installed = entries.filter(({ id }) => id <= 139);
    expect(installed.map(({ id }) => id)).toEqual(
      Array.from({ length: 139 }, (_, index) => index + 1),
    );
    const digest = NodeCrypto.createHash("sha256");
    for (const { id, name } of installed) {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      digest.update(`${id}:${name}:${migrationBodySha256(file)}\n`);
    }
    expect(digest.digest("hex")).toBe(
      "897180ce9ee3e1e9163c296f08555d0740a53e46948f8143ee8a8fff0be17e4c",
    );
    const added = entries.filter(({ id }) => id >= 140 && id <= 173);
    expect(added.map(({ id }) => id)).toEqual(
      Array.from({ length: 34 }, (_, index) => index + 140),
    );
    expect(added.filter(({ id }) => id === 152 || id === 153)).toEqual([
      { id: 152, name: "HomeWidgets" },
      { id: 153, name: "HomeWidgetInlineWorkOutput" },
    ]);
  });

  it("[control:r9-sync-migration-ids] keeps the bodies of ids 1 to 174 and appends upstream's operations at 175 to 186", () => {
    const entries = readRegistry(registrySource);
    const digest = NodeCrypto.createHash("sha256");
    for (const { id, name } of entries.filter((entry) => entry.id <= 174)) {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      digest.update(`${id}:${name}:${migrationBodySha256(file)}\n`);
    }
    expect(digest.digest("hex")).toBe(
      "4e70ab0355deb0663b6acca2d8c75dec989684e888984bf6e528820648ec92f8",
    );
    expect(entries.filter(({ id }) => id > 174 && id <= 186)).toEqual([
      { id: 175, name: "TaskFolderBaseBranch" },
      { id: 176, name: "DeletedThreadWorktreeIndex" },
      { id: 177, name: "PullRequestWatchCandidateIndex" },
      { id: 178, name: "RemoteResultIndex" },
      { id: 179, name: "DeletedThreadIndex" },
      { id: 180, name: "RunProviderInstanceIndex" },
      { id: 181, name: "WorkflowStepThreadIndexes" },
      { id: 182, name: "ProviderAutoUpdateReleases" },
      { id: 183, name: "ScheduledTaskCreatedFrom" },
      { id: 184, name: "ContextHandoffWindowIndex" },
      { id: 185, name: "ScopedMessageSearchThreadTriggers" },
      { id: 186, name: "RefreshEscapeSearchText" },
    ]);
  });

  it("[control:sync018-migrations] keeps the bodies of ids 1 to 187 and appends four operations in release order", () => {
    const entries = readRegistry(registrySource);
    const digest = NodeCrypto.createHash("sha256");
    for (const { id, name } of entries.filter((entry) => entry.id <= 187)) {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      digest.update(`${id}:${name}:${migrationBodySha256(file)}\n`);
    }
    expect(digest.digest("hex")).toBe(
      "500fb872165416519b8d89a2442c2abbed2014a61e6eba05d52cd23816950c27",
    );
    expect(entries.filter(({ id }) => id > 187 && id <= 191)).toEqual([
      { id: 188, name: "WorkflowStepMessage" },
      { id: 189, name: "DeletedThreadCleanupClaims" },
      { id: 190, name: "LatestAuthoredMessageIndex" },
      { id: 191, name: "FewerEventIndexWrites" },
    ]);
  });

  it("[control:sync-post-018-migrations] keeps the bodies of ids 1 to 192 and appends post-0.1.18 operations at 193 to 201", () => {
    const entries = readRegistry(registrySource);
    const digest = NodeCrypto.createHash("sha256");
    for (const { id, name } of entries.filter((entry) => entry.id <= 192)) {
      const file = NodePath.join(
        persistence,
        "Migrations",
        `${String(id).padStart(3, "0")}_${name}.ts`,
      );
      digest.update(`${id}:${name}:${migrationBodySha256(file)}\n`);
    }
    expect(digest.digest("hex")).toBe(
      "cb07bd796a7e70071426413f7c201296d2adc2ffe86c249cfe72b2ce1035b16f",
    );
    expect(entries.filter(({ id }) => id > 192)).toEqual([
      { id: 193, name: "ResumingMessageIndex" },
      { id: 194, name: "RunningNativeSubagentIndex" },
      { id: 195, name: "RefreshMultilineInlineCodeSearchText" },
      { id: 196, name: "SharedSessionSubagentIndexes" },
      { id: 197, name: "LaunchNotices" },
      { id: 198, name: "SubagentThreadIndex" },
      { id: 199, name: "RunInstanceExecutionOrder" },
      { id: 200, name: "FewerTurnItemIndexes" },
      { id: 201, name: "ProgressWrites" },
    ]);
  });
});
