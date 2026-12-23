import * as NodeAssert from "node:assert/strict";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

const SetupContract = Schema.Struct({
  Repository: Schema.String,
  DocumentPaths: Schema.Array(Schema.String),
  DomainPaths: Schema.Array(Schema.String),
  Roles: Schema.Array(Schema.String),
  WayfinderLabels: Schema.Array(Schema.String),
  DecisionRecord: Schema.String,
});
const decodeContract = Schema.decodeUnknownSync(SetupContract);
const decodeRoleRow = Schema.decodeUnknownSync(Schema.Tuple([Schema.String, Schema.String]));
const decodeProof = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ domain: Schema.Struct({ glossary: Schema.String }) })),
);

function resolveAgentSkills(
  instructions: string,
  documents: ReadonlyMap<string, string>,
  expected: typeof SetupContract.Type,
) {
  const block = instructions.match(/(?:^|\n)## Agent skills\n([\s\S]*?)(?=\n## |$)/);
  NodeAssert.ok(block?.[1], "AGENTS.md must contain its Agent skills block");
  const pointers = new Set(
    [...block[1].matchAll(/(?<=\x60)docs\/agents\/[^\x60]+\.md(?=\x60)/g)].map((match) => match[0]),
  );
  const tracker = documents.get("docs/agents/issue-tracker.md");
  const triage = documents.get("docs/agents/triage-labels.md");
  const domain = documents.get("docs/agents/domain.md");
  NodeAssert.ok(typeof tracker === "string");
  NodeAssert.ok(typeof triage === "string");
  NodeAssert.ok(typeof domain === "string");
  const repository = tracker.match(/(?<=\x60--repo )[^\x60]+(?=\x60)/)?.[0];
  NodeAssert.ok(repository, "The tracker must name its destination repository");
  const instructionRepositories = new Set(
    [...block[1].matchAll(/(?<=\x60)[\w.-]+\/[\w.-]+(?=\x60)/g)].map((match) => match[0]),
  );
  NodeAssert.deepEqual(instructionRepositories, new Set([repository]));
  const commands = [...tracker.matchAll(/(?<=\x60)gh [^\x60]+(?=\x60)/g)];
  NodeAssert.ok(commands.length > 0, "The tracker must provide GitHub commands");
  for (const command of commands) {
    NodeAssert.equal(command[0].match(/(?<=--repo\s)\S+/)?.[0], repository);
  }
  const rows = [...triage.matchAll(/^\|\s*\x60[^\x60]+\x60\s*\|\s*\x60[^\x60]+\x60\s*\|/gm)].map(
    (match) => decodeRoleRow([...match[0].matchAll(/\x60([^\x60]+)\x60/g)].map((cell) => cell[1])),
  );
  const labels = new Map(rows);
  NodeAssert.equal(labels.size, rows.length, "Each triage role must have one row");
  const domainPaths = new Set(
    [...domain.matchAll(/(?<=\x60)docs\/(?:internals|adr)\/[^\x60]*(?=\x60)/g)].map(
      (match) => match[0],
    ),
  );
  const wayfinderLabels = new Set(
    [...tracker.matchAll(/(?<=\x60)wayfinder:[a-z-]+(?=\x60)/g)].map((match) => match[0]),
  );
  const prSurface = tracker.match(/^PRs as a request surface: (yes|no)\.$/m)?.[1];
  NodeAssert.ok(prSurface, "The tracker must declare its PR request policy");
  const prRequests = prSurface === "yes";
  const decisionRecord = tracker.match(/^Default decision record:\s*\x60([^\x60]+)\x60\.$/m)?.[1];
  NodeAssert.equal(repository, expected.Repository);
  NodeAssert.deepEqual(pointers, new Set(expected.DocumentPaths));
  NodeAssert.deepEqual(labels, new Map(expected.Roles.map((role) => [role, role])));
  NodeAssert.deepEqual(domainPaths, new Set(expected.DomainPaths));
  NodeAssert.equal(prRequests, false);
  NodeAssert.deepEqual(wayfinderLabels, new Set(expected.WayfinderLabels));
  NodeAssert.equal(decisionRecord, expected.DecisionRecord);
  return { repository, pointers, labels, domainPaths, prRequests, wayfinderLabels, decisionRecord };
}

const loadSetup = Effect.fn("AgentSkills.loadSetup")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = new URL("../", import.meta.url);
  const modelConfig = yield* fileSystem.readFileString(
    NodeURL.fileURLToPath(new URL(".astack/models/AgentSkillsSetup.cfg", root)),
  );
  const raw: unknown = Object.fromEntries(
    [...modelConfig.matchAll(/^  \w+ = .+$/gm)].map((match) => {
      const separator = match[0].indexOf(" = ");
      const value = match[0].slice(separator + 3);
      return [
        match[0].slice(2, separator),
        JSON.parse(value.startsWith("{") ? "[" + value.slice(1, -1) + "]" : value),
      ];
    }),
  );
  const expected = decodeContract(raw);
  const documents = new Map<string, string>();
  for (const path of expected.DocumentPaths) {
    documents.set(
      path,
      yield* fileSystem.readFileString(NodeURL.fileURLToPath(new URL(path, root))),
    );
  }
  const instructions = yield* fileSystem.readFileString(
    NodeURL.fileURLToPath(new URL("AGENTS.md", root)),
  );
  return { root, expected, documents, instructions };
});

it.layer(NodeServices.layer)("agent skills configuration", (it) => {
  it.effect(
    "preserves the selected routes, labels, domain targets, and decision record [control:AGENT-SKILLS-CONFIG]",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const { root, expected, documents, instructions } = yield* loadSetup();
        const configuration = resolveAgentSkills(instructions, documents, expected);
        expect(configuration).toEqual({
          repository: expected.Repository,
          pointers: new Set(expected.DocumentPaths),
          labels: new Map(expected.Roles.map((role) => [role, role])),
          domainPaths: new Set(expected.DomainPaths),
          prRequests: false,
          wayfinderLabels: new Set(expected.WayfinderLabels),
          decisionRecord: expected.DecisionRecord,
        });
        const sharedGlossaries = [...configuration.domainPaths].filter((path) =>
          path.endsWith("/glossary.md"),
        );
        expect(sharedGlossaries).toHaveLength(1);
        const proofDirectory = NodeURL.fileURLToPath(new URL(".astack/proof/", root));
        const proofFiles = (yield* fileSystem.readDirectory(proofDirectory)).filter((file) =>
          file.endsWith(".json"),
        );
        expect(proofFiles.length).toBeGreaterThan(0);
        for (const file of proofFiles) {
          const proof = decodeProof(
            yield* fileSystem.readFileString(paths.join(proofDirectory, file)),
          );
          expect(proof.domain.glossary, file).toBe(sharedGlossaries[0]);
        }
        for (const path of configuration.domainPaths) {
          const target = yield* fileSystem.stat(NodeURL.fileURLToPath(new URL(path, root)));
          expect(target.type, path).toBe(path.endsWith("/") ? "Directory" : "File");
        }
      }),
  );

  it.effect("rejects an instruction block that routes to another repository", () =>
    Effect.gen(function* () {
      const { expected, documents, instructions } = yield* loadSetup();
      const wrongInstructions = instructions.replace(
        "\x60" + expected.Repository + "\x60",
        "\x60wrong/cocode\x60",
      );
      expect(() => resolveAgentSkills(wrongInstructions, documents, expected)).toThrow(
        NodeAssert.AssertionError,
      );
    }),
  );

  it.effect("rejects an unapproved Wayfinder label", () =>
    Effect.gen(function* () {
      const { expected, documents, instructions } = yield* loadSetup();
      const tracker = documents.get("docs/agents/issue-tracker.md");
      NodeAssert.ok(typeof tracker === "string");
      const wrongDocuments = new Map(documents);
      wrongDocuments.set(
        "docs/agents/issue-tracker.md",
        tracker.replace(/\x60wayfinder:map\x60/, "\x60wayfinder:wrong\x60"),
      );
      expect(() => resolveAgentSkills(instructions, wrongDocuments, expected)).toThrow(
        NodeAssert.AssertionError,
      );
    }),
  );
});
