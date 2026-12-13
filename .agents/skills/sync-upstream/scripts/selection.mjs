import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const revision = /^[0-9a-f]{40}$/u;
const fingerprint = /^[0-9a-f]{64}$/u;
const selected = new Set(["import", "adapt"]);
const channels = [
  "modelCatalog",
  "relay",
  "ota",
  "release",
  "npm",
  "smoke",
  "testflight",
  "web",
  "finalization",
];

export function digest(bytes) {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

function git(directory, ...args) {
  const output = NodeChildProcess.execFileSync(
    "git",
    ["--no-replace-objects", "--no-lazy-fetch", ...args],
    {
      cwd: directory,
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return new TextDecoder("utf8", { fatal: true }).decode(output);
}

function changesAgainst(tokens, parent) {
  const changes = [];
  while (tokens.at(0)?.trimStart().startsWith(":")) {
    const header = tokens.shift().trimStart();
    const path = tokens.shift();
    const [before, after, oldBlob, newBlob, status] = header.slice(1).split(" ");
    if (!path || !revision.test(oldBlob) || !revision.test(newBlob) || !status)
      throw new Error("invalid Git change");
    changes.push({ parent, path, status, before, after, oldBlob, newBlob });
  }
  for (const change of changes) {
    const stat = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec(tokens.shift());
    if (!stat || stat[3] !== change.path) throw new Error("missing statistics for " + change.path);
    change.added = stat[1];
    change.removed = stat[2];
  }
  return changes;
}

export function readRange(directory, base, tip) {
  if (!revision.test(base) || !revision.test(tip)) throw new Error("use full Git revisions");
  if (git(directory, "merge-base", base, tip).trim() !== base)
    throw new Error("base is not an ancestor");
  const range = base + ".." + tip;
  const ids = git(directory, "rev-list", "--reverse", range).trim().split("\n").filter(Boolean);
  const flags = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--raw",
    "--no-abbrev",
    "--numstat",
    "-z",
  ];
  const log = git(
    directory,
    "log",
    "--reverse",
    "--root",
    "--diff-merges=first-parent",
    "--format=%x00commit %H%x00%P%x00%T%x00%s",
    ...flags,
    range,
  );
  const rows = log
    .split(/\0(?=commit [0-9a-f]{40}\0)/u)
    .slice(1)
    .map((entry, index) => {
      const tokens = entry.split("\0");
      const sha = tokens.shift().slice(7);
      const parents = tokens.shift().split(" ").filter(Boolean);
      const tree = tokens.shift();
      const subject = tokens.shift();
      if (sha !== ids[index] || !revision.test(tree) || parents.some((p) => !revision.test(p)))
        throw new Error("unexpected history at " + sha);
      const changes = changesAgainst(tokens, parents[0] ?? null);
      if (tokens.some(Boolean)) throw new Error("unparsed Git data at " + sha);
      for (const parent of parents.slice(1)) {
        const diff = git(directory, "diff", ...flags, parent, sha).split("\0");
        changes.push(...changesAgainst(diff, parent));
        if (diff.some(Boolean)) throw new Error("unparsed merge at " + sha);
      }
      return { sha, parents, tree, subject, changes };
    });
  if (rows.length !== ids.length) throw new Error("incomplete inventory");
  return rows;
}

export function bindParts(history, pins, split) {
  if (!revision.test(pins.fork) || !fingerprint.test(pins.rules))
    throw new Error("invalid fork or rules");
  const rows = new Map(history.map((row) => [row.sha, row]));
  if (rows.size !== history.length) throw new Error("duplicate commit");
  const remaining = new Set(
    history.flatMap((row) =>
      Array.from({ length: Math.max(row.changes.length, 1) }, (_, i) => row.sha + ":" + i),
    ),
  );
  const sources = new Map();
  for (const part of split) {
    const sha = part.key.split("/")[0];
    const row = rows.get(sha);
    if (
      !row ||
      !Number.isSafeInteger(part.touch) ||
      part.touch < 0 ||
      part.touch >= Math.max(row.changes.length, 1)
    )
      throw new Error("unknown change " + part.key);
    if (sources.has(part.key)) throw new Error("duplicate part " + part.key);
    if (!Array.isArray(part.requires)) throw new Error("missing prerequisites " + part.key);
    remaining.delete(sha + ":" + part.touch);
    sources.set(part.key, { row, part });
  }
  if (remaining.size) throw new Error("missing change " + remaining.values().next().value);
  const computing = new Set();
  const bound = new Map();
  function bind(key) {
    if (computing.has(key)) throw new Error("dependency cycle " + key);
    if (bound.has(key)) return bound.get(key);
    const source = sources.get(key);
    if (!source) throw new Error("unknown prerequisite " + key);
    computing.add(key);
    const { row, part } = source;
    const change = row.changes[part.touch];
    const dependencies = part.requires.map((id) => bind(id).input);
    const input = digest(
      JSON.stringify([pins.fork, pins.rules, row.tree, part, change, dependencies]),
    );
    const item = { key, source: change?.path, target: part.target, requires: part.requires, input };
    computing.delete(key);
    bound.set(key, item);
    return item;
  }
  return split.map((part) => bind(part.key));
}

export function selectionDigest(decisions) {
  const choices = indexParts(decisions);
  const entries = [];
  for (const key of [...choices.keys()].sort()) {
    const choice = choices.get(key);
    checkDecision(choice);
    if (choice.review === "pending") throw new Error("pending review " + key);
    entries.push([key, choice.input, choice.kind, choice.requires]);
  }
  return digest(JSON.stringify(entries));
}

export function recordShipment(parts, decisions, release, receipts) {
  const accepted = selectParts(parts, decisions);
  if (selectionDigest(decisions) !== release.selection) throw new Error("selection changed");
  if (resumeRelease(release, receipts).length) throw new Error("incomplete release");
  const included = new Set(accepted.map((part) => part.key));
  return decisions.map((choice) =>
    included.has(choice.key) && !choice.shippedIn
      ? { ...choice, shippedIn: release.commit }
      : choice,
  );
}

function indexParts(parts) {
  const index = new Map();
  for (const part of parts) {
    if (!/^[a-f0-9]{40}\/\S+$/u.test(part.key) || !fingerprint.test(part.input))
      throw new Error("invalid part identity");
    if (index.has(part.key)) throw new Error("duplicate " + part.key);
    index.set(part.key, part);
  }
  return index;
}

function checkDecision(choice) {
  if (choice.review !== undefined && (choice.review !== "pending" || choice.kind !== "defer"))
    throw new Error("invalid review " + choice.key);
  if (
    choice.shippedIn !== undefined &&
    (!selected.has(choice.kind) || !revision.test(choice.shippedIn))
  )
    throw new Error("invalid shipment " + choice.key);
  if (!["import", "adapt", "covered", "skip", "defer"].includes(choice.kind))
    throw new Error("unresolved " + choice.key);
  if (typeof choice.reason !== "string" || !choice.reason.trim() || !Array.isArray(choice.requires))
    throw new Error("missing reason or prerequisites for " + choice.key);
  if (
    (selected.has(choice.kind) || choice.kind === "covered") &&
    (typeof choice.evidence !== "string" || !choice.evidence.trim())
  )
    throw new Error("missing evidence for " + choice.key);
}

export function selectParts(parts, decisions) {
  const expected = indexParts(parts);
  const choices = indexParts(decisions);
  for (const choice of decisions) {
    if (!expected.has(choice.key)) throw new Error("unknown part " + choice.key);
    if (expected.get(choice.key).input !== choice.input)
      throw new Error("stale decision " + choice.key);
    checkDecision(choice);
    const { requires } = expected.get(choice.key);
    if (
      requires &&
      (requires.length !== choice.requires.length ||
        requires.some((id, i) => id !== choice.requires[i]))
    )
      throw new Error("changed prerequisites " + choice.key);
  }
  const visiting = new Set();
  const done = new Set();
  const targets = new Map();
  const result = [];
  function visit(key) {
    if (done.has(key)) return;
    if (visiting.has(key)) throw new Error("dependency cycle " + key);
    const part = expected.get(key);
    const choice = choices.get(key);
    if (!part) throw new Error("unknown prerequisite " + key);
    if (!choice) throw new Error("missing decision " + key);
    visiting.add(key);
    if (selected.has(choice.kind) || choice.kind === "covered") {
      for (const dependency of choice.requires) {
        visit(dependency);
        if (["skip", "defer"].includes(choices.get(dependency).kind))
          throw new Error("unresolved dependency " + dependency);
      }
    }
    if (selected.has(choice.kind)) {
      if (
        !part.source ||
        !part.target ||
        part.target.split("/").some((segment) => ["", ".", "..", ".git"].includes(segment))
      )
        throw new Error("invalid path " + key);
      const existing = targets.get(part.target);
      if (existing && existing !== part.source)
        throw new Error("rename collision at " + part.target);
      targets.set(part.target, part.source);
      if (!choice.shippedIn) result.push(part);
    }
    visiting.delete(key);
    done.add(key);
  }
  for (const part of parts) visit(part.key);
  return result;
}

export function remainingParts(record) {
  indexParts(record);
  return record.filter((choice) => {
    checkDecision(choice);
    return choice.kind === "defer" || (selected.has(choice.kind) && !choice.shippedIn);
  });
}

export function resumeRelease(release, receipts) {
  if (
    !fingerprint.test(release.selection) ||
    !revision.test(release.tree) ||
    !revision.test(release.commit) ||
    !/^v\d+\.\d+\.\d+$/u.test(release.version)
  )
    throw new Error("invalid release");
  const required = [...channels];
  if (release.followUpCommit !== undefined || release.followUpTree !== undefined) {
    if (!revision.test(release.followUpCommit) || !revision.test(release.followUpTree))
      throw new Error("invalid follow-up");
    required.push("followUpModelCatalog", "followUpRelay", "followUpOta");
  }
  if (!release.artifacts || !Object.hasOwn(release.artifacts, "modelCatalog"))
    throw new Error("missing artifact modelCatalog");
  for (const [name, hash] of Object.entries(release.artifacts)) {
    if (!required.includes(name)) throw new Error("unknown channel " + name);
    if (typeof hash !== "string" || !fingerprint.test(hash))
      throw new Error("invalid artifact " + name);
  }
  const verified = new Set();
  for (const receipt of receipts) {
    const name = receipt.channel;
    if (verified.has(name)) throw new Error("duplicate receipt " + name);
    if (!required.includes(name)) throw new Error("unknown channel " + name);
    if (!Object.hasOwn(release.artifacts, name)) throw new Error("missing artifact " + name);
    const followUp = name.startsWith("followUp");
    const commit = followUp ? release.followUpCommit : release.commit;
    const tree = followUp ? release.followUpTree : release.tree;
    if (
      receipt.selection !== release.selection ||
      receipt.commit !== commit ||
      receipt.version !== release.version ||
      receipt.tree !== tree ||
      receipt.artifact !== release.artifacts[name] ||
      typeof receipt.run !== "string" ||
      !receipt.run.trim()
    ) {
      throw new Error("receipt mismatch " + name);
    }
    verified.add(name);
  }
  return required.filter((channel) => !verified.has(channel));
}

export function saveRecord(file, previous, record) {
  const bytes = JSON.stringify(record, null, 2) + "\n";
  const lock = file + ".lock";
  const fd = NodeFS.openSync(lock, "wx", 0o600);
  try {
    try {
      const current = NodeFS.existsSync(file) ? digest(NodeFS.readFileSync(file)) : null;
      if (current !== previous) throw new Error("record changed");
      NodeFS.writeFileSync(fd, bytes);
      NodeFS.fsyncSync(fd);
    } finally {
      NodeFS.closeSync(fd);
    }
    NodeFS.renameSync(lock, file);
  } catch (error) {
    NodeFS.rmSync(lock, { force: true });
    throw error;
  }
  return digest(bytes);
}

if (import.meta.main) {
  const [directory, base, tip] = process.argv.slice(2);
  if (!directory || !base || !tip)
    throw new Error("Usage: node selection.mjs REPOSITORY BASE_SHA TIP_SHA");
  process.stdout.write(JSON.stringify(readRange(directory, base, tip)) + "\n");
}
