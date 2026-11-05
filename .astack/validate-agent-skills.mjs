import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";

function resolveAgentSkills(instructions, documents) {
  const block = instructions.match(/(?:^|\n)## Agent skills\n([\s\S]*?)(?=\n## |$)/);
  NodeAssert.ok(block?.[1], "AGENTS.md must contain its Agent skills block");
  const pointers = new Set(
    [...block[1].matchAll(/\x60(docs\/agents\/[^\x60]+\.md)\x60/g)].map((match) => {
      return match[1];
    }),
  );
  const tracker = documents.get("docs/agents/issue-tracker.md");
  const triage = documents.get("docs/agents/triage-labels.md");
  const domain = documents.get("docs/agents/domain.md");
  NodeAssert.equal(typeof tracker, "string");
  NodeAssert.equal(typeof triage, "string");
  NodeAssert.equal(typeof domain, "string");
  const repository = tracker.match(/\x60--repo ([^\x60]+)\x60/)?.[1];
  NodeAssert.ok(repository, "The tracker must name its destination repository");
  const commands = [...tracker.matchAll(/\x60(gh [^\x60]+)\x60/g)];
  NodeAssert.ok(commands.length > 0, "The tracker must provide GitHub commands");
  for (const command of commands) {
    NodeAssert.equal(command[1].match(/--repo\s+(\S+)/)?.[1], repository);
  }
  const rows = [
    ...triage.matchAll(/^\|\s*\x60([^\x60]+)\x60\s*\|\s*\x60([^\x60]+)\x60\s*\|/gm),
  ].map((match) => {
    return [match[1], match[2]];
  });
  const labels = new Map(rows);
  NodeAssert.equal(labels.size, rows.length, "Each triage role must have one row");
  const domainPaths = new Set(
    [...domain.matchAll(/\x60(docs\/(?:internals|adr)\/[^\x60]*)\x60/g)].map((match) => {
      return match[1];
    }),
  );
  const prSurface = tracker.match(/^PRs as a request surface: (yes|no)\.$/m)?.[1];
  NodeAssert.ok(prSurface, "The tracker must declare its PR request policy");
  return { repository, pointers, labels, domainPaths, prRequests: prSurface === "yes" };
}

const root = new URL("../", import.meta.url);
const controlCommand = "node " + new URL(import.meta.url).pathname.slice(root.pathname.length);
const workflow = NodeFS.readFileSync(new URL(".github/workflows/ci.yml", root), "utf8");
NodeAssert.ok(
  [...workflow.matchAll(/^\s+run:\s+(.+)$/gm)].some(([, command]) => command === controlCommand),
  "CI must run the agent skills control",
);
const modelConfig = NodeFS.readFileSync(
  new URL("models/AgentSkillsSetup.cfg", import.meta.url),
  "utf8",
);
const expected = Object.fromEntries(
  [...modelConfig.matchAll(/^  (\w+) = (.+)$/gm)].map((match) => {
    const value = match[2];
    return [match[1], JSON.parse(value.startsWith("{") ? "[" + value.slice(1, -1) + "]" : value)];
  }),
);
NodeAssert.equal(typeof expected.Repository, "string");
for (const name of ["DocumentPaths", "DomainPaths", "Roles"]) {
  NodeAssert.ok(Array.isArray(expected[name]));
  NodeAssert.ok(expected[name].every((value) => typeof value === "string"));
}
const documents = new Map(
  expected.DocumentPaths.map((path) => [path, NodeFS.readFileSync(new URL(path, root), "utf8")]),
);
const configuration = resolveAgentSkills(
  NodeFS.readFileSync(new URL("AGENTS.md", root), "utf8"),
  documents,
);
NodeAssert.equal(configuration.repository, expected.Repository);
NodeAssert.deepEqual(configuration.pointers, new Set(expected.DocumentPaths));
NodeAssert.deepEqual(configuration.labels, new Map(expected.Roles.map((role) => [role, role])));
NodeAssert.deepEqual(configuration.domainPaths, new Set(expected.DomainPaths));
NodeAssert.equal(configuration.prRequests, false);
for (const path of configuration.domainPaths) {
  const target = NodeFS.lstatSync(new URL(path, root));
  NodeAssert.ok(path.endsWith("/") ? target.isDirectory() : target.isFile(), path);
}
console.log("ok: resolved setup routes and default roles [control:AGENT-SKILLS-CONFIG]");
