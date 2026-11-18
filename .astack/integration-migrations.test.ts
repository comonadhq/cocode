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

const ENTRY = /^\s*\[(?<id>\d+), "(?<name>\w+)", Migration\d+\],$/gm;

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

const registrySource = NodeFS.readFileSync(NodePath.join(persistence, "Migrations.ts"), "utf8");

describe("installed migration identities", () => {
  it("[control:int-migrations-installed-identities] keeps ids 77 to 93 and rejects an overwrite", () => {
    expect(readRegistry(registrySource).slice(0, 93)).toEqual(
      Array.from({ length: 93 }, (_, index) => ({
        id: index + 1,
        name: expect.stringMatching(/^\w+$/),
      })),
    );
    expect(registryProblems(registrySource)).toEqual([]);

    const overwritten = registrySource.replace(
      '[79, "SharedContext", Migration0079]',
      '[79, "DelegatedRecoveryIndexes", Migration0079]',
    );
    expect(registryProblems(overwritten)).toEqual([
      "id 79 must stay SharedContext, found DelegatedRecoveryIndexes",
      "DelegatedRecoveryIndexes moved to id 79",
    ]);

    const renumbered = registrySource.replace(
      '[80, "SharedContextCaptureHeaders", Migration0080],',
      '[81, "SharedContextCaptureHeaders", Migration0081],',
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
});
