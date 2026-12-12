import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as TestRunner from "vite-plus/test";
import {
  readRange,
  selectParts,
  selectionDigest,
  resumeRelease,
  remainingParts,
  saveRecord,
  digest,
} from "./selection.mjs";

function temporary(t) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "upstream-"));
  t.onTestFinished(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

TestRunner.test(
  "[control:sync-history] includes disappearing paths, binaries, empty commits and the resolution against each parent",
  (t) => {
    const dir = temporary(t);
    const git = (...args) =>
      NodeChildProcess.execFileSync(
        "git",
        [
          "-c",
          "user.name=Maintainer",
          "-c",
          "user.email=test@example.org",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: dir, encoding: "utf8" },
      ).trim();
    const commit = (subject) => {
      git("add", "--all");
      git("commit", "--allow-empty", "-m", subject);
      return git("rev-parse", "HEAD");
    };
    git("init", "-b", "main");
    const base = commit("base");
    NodeFS.writeFileSync(NodePath.join(dir, "deleted\tfile"), Buffer.from([0, 1]));
    const first = commit("feat: added");
    git("switch", "-qc", "other");
    NodeFS.writeFileSync(NodePath.join(dir, "label"), "other\n");
    const other = commit("side");
    git("switch", "-q", "main");
    NodeFS.rmSync(NodePath.join(dir, "deleted\tfile"));
    NodeFS.writeFileSync(NodePath.join(dir, "label"), "main\n");
    const main = commit("main");
    NodeAssert.throws(() => git("merge", "other"));
    NodeFS.writeFileSync(NodePath.join(dir, "label"), "resolution\n");
    const merge = commit("resolve");
    const tip = commit("empty");
    const result = readRange(dir, base, tip);
    NodeAssert.deepEqual(
      result.map((row) => row.sha),
      git("rev-list", "--reverse", base + ".." + tip).split("\n"),
    );
    NodeAssert.equal(result[0].sha, first);
    NodeAssert.deepEqual(
      result[0].changes.map((c) => [c.path, c.added, c.removed, c.status]),
      [["deleted\tfile", "-", "-", "A"]],
    );
    NodeAssert.equal(result.find((row) => row.sha === main).changes[0].status, "D");
    NodeAssert.deepEqual(
      result
        .find((row) => row.sha === merge)
        .changes.filter((c) => c.path === "label")
        .map((c) => [c.parent, c.added, c.removed]),
      [
        [main, "1", "1"],
        [other, "1", "1"],
      ],
    );
    NodeAssert.deepEqual(result.at(-1).changes, []);
    NodeAssert.deepEqual(readRange(dir, tip, tip), []);
    NodeAssert.throws(() => readRange(dir, main, other), /ancestor/);
  },
);

const first = "a".repeat(40),
  second = "b".repeat(40);
const ios = {
  key: first + "/ios",
  source: "apps/mobile/file",
  target: "apps/mobile/file",
  input: digest("first"),
};
const nitro = {
  key: first + "/other",
  source: "apps/mobile-nitro/file",
  target: "apps/mobile-nitro/file",
  input: digest("second"),
};
const later = {
  key: second + "/chart",
  source: "apps/mobile/chart",
  target: "apps/mobile/chart",
  input: digest("third"),
};
const parts = [ios, nitro, later];
const decision = (part, kind, requires = []) => ({
  key: part.key,
  input: part.input,
  kind,
  requires,
  reason: "maintainer decision",
  evidence: "verified case",
});
const choices = [
  decision(ios, "adapt"),
  decision(nitro, "skip"),
  decision(later, "import", [ios.key]),
];

TestRunner.test(
  "[control:sync-parts] selects only approved behavior and rejects stale, duplicate, missing and unknown parts",
  () => {
    NodeAssert.deepEqual(selectParts(parts, choices), [ios, later]);
    NodeAssert.throws(() => selectParts(parts, [choices[0], choices[0], choices[2]]), /duplicate/);
    NodeAssert.throws(() => selectParts(parts, choices.slice(1)), /missing/);
    NodeAssert.throws(
      () => selectParts(parts, [...choices, { ...choices[0], key: first + "/other-part" }]),
      /unknown/,
    );
    NodeAssert.throws(
      () => selectParts([{ ...ios, input: digest("changed") }, nitro, later], choices),
      /stale/,
    );
    NodeAssert.throws(
      () => selectParts([ios, nitro, { ...later, target: ios.target }], choices),
      /collision/,
    );
    NodeAssert.throws(
      () =>
        selectParts(parts, [{ ...choices[0], kind: "covered", evidence: "" }, ...choices.slice(1)]),
      /evidence/,
    );
  },
);

TestRunner.test(
  "[control:sync-dependencies] rejects unresolved or cyclic prerequisites and orders accepted dependencies first",
  () => {
    for (const kind of ["skip", "defer", "open"]) {
      NodeAssert.throws(
        () => selectParts(parts, [decision(ios, kind), ...choices.slice(1)]),
        /unresolved/,
      );
    }
    NodeAssert.throws(
      () => selectParts(parts, [decision(ios, "import", [later.key]), ...choices.slice(1)]),
      /cycle/,
    );
    NodeAssert.throws(
      () =>
        selectParts(parts, [
          ...choices.slice(0, 2),
          decision(later, "import", [first + "/absent"]),
        ]),
      /unknown/,
    );
    NodeAssert.deepEqual(selectParts([later, ios, nitro], choices), [ios, later]);
  },
);

TestRunner.test(
  "[control:sync-carried] keeps a deferred sibling and all 49 later rows on an empty next interval",
  () => {
    const tail = Array.from({ length: 50 }, (_, i) => ({
      ...decision(later, "defer"),
      key: i.toString(16).padStart(40, "0") + "/part",
    }));
    const shipped = { ...choices[0], shippedIn: second };
    const deferred = decision(nitro, "defer");
    NodeAssert.deepEqual(
      remainingParts([
        shipped,
        deferred,
        { ...tail[0], kind: "import", shippedIn: second },
        ...tail.slice(1),
      ]),
      [deferred, ...tail.slice(1)],
    );
  },
);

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
const release = {
  selection: selectionDigest(choices),
  commit: first,
  tree: second,
  version: "v1.2.3",
  artifacts: Object.fromEntries(channels.map((name) => [name, digest(name)])),
};
const receipts = channels.map((channel) => ({
  commit: first,
  tree: second,
  version: release.version,
  selection: release.selection,
  channel,
  artifact: digest(channel),
  run: "run-" + channel,
}));

TestRunner.test(
  "[control:sync-channels] checks all receipts, including concurrent publications, before reporting missing work",
  () => {
    for (let mask = 0; mask < 2 ** channels.length; mask++) {
      const done = receipts.filter((_, i) => mask & (1 << i));
      NodeAssert.deepEqual(
        resumeRelease(release, done),
        channels.filter((_, i) => !(mask & (1 << i))),
      );
      for (const receipt of done) {
        NodeAssert.throws(
          () =>
            resumeRelease(
              release,
              done.map((r) => (r === receipt ? { ...r, artifact: digest("changed") } : r)),
            ),
          /mismatch/,
        );
      }
    }
    NodeAssert.deepEqual(
      resumeRelease(
        release,
        receipts.filter((r) => r.channel !== "web"),
      ),
      ["web"],
    );
    NodeAssert.throws(() => resumeRelease(release, [...receipts, receipts[0]]), /duplicate/);
    NodeAssert.throws(
      () => resumeRelease(release, [{ ...receipts[5], commit: second }]),
      /mismatch/,
    );
    const waiting = ["smoke", "web", "finalization"];
    const done = receipts.filter(({ channel }) => !waiting.includes(channel));
    const artifacts = Object.fromEntries(done.map(({ channel, artifact }) => [channel, artifact]));
    const partial = { ...release, artifacts };
    NodeAssert.deepEqual(resumeRelease(partial, done), waiting);
    NodeAssert.throws(() => resumeRelease(partial, receipts), /missing artifact smoke/);
    NodeAssert.throws(
      () => resumeRelease({ ...release, artifacts: { ...artifacts, web: "pending" } }, done),
      /invalid artifact web/,
    );
    NodeAssert.throws(() => resumeRelease({ ...release, artifacts: {} }, []), /missing/);
  },
);

TestRunner.test(
  "[control:sync-record] keeps the previous durable record when another maintainer already saved a result",
  (t) => {
    const file = NodePath.join(temporary(t), "record.json");
    const before = saveRecord(file, null, { reviewed: first });
    const after = saveRecord(file, before, { reviewed: second });
    NodeAssert.throws(() => saveRecord(file, before, { reviewed: first }), /changed/);
    NodeAssert.equal(digest(NodeFS.readFileSync(file)), after);
    NodeAssert.deepEqual(JSON.parse(NodeFS.readFileSync(file)), { reviewed: second });
  },
);

TestRunner.test(
  "[control:sync-inventory] binds every source operation and decision to its inputs and reviewed dependencies",
  async () => {
    const { bindParts } = await import("./selection.mjs");
    const history = [
      { sha: first, tree: first, changes: [{ path: "file" }] },
      { sha: second, tree: second, changes: [{ path: "other" }] },
    ];
    const pins = { fork: first, rules: digest("rules") };
    const split = [
      { key: first + "/a", touch: 0, target: "file", requires: [] },
      { key: first + "/b", touch: 0, target: "file", requires: [] },
      { key: second + "/c", touch: 0, target: "other", requires: [first + "/a"] },
    ];
    const inventory = bindParts(history, pins, split);
    const approved = inventory.map((p) => decision(p, "adapt", p.requires));
    NodeAssert.deepEqual(selectParts(inventory, approved), inventory);
    NodeAssert.throws(() => bindParts(history, pins, split.slice(0, 2)), /missing change/);
    NodeAssert.throws(
      () => bindParts(history, pins, [...split, { ...split[0], touch: 1 }]),
      /unknown change/,
    );
    NodeAssert.throws(
      () => selectParts(inventory, [approved[0], approved[1], { ...approved[2], requires: [] }]),
      /prerequisite/,
    );
    for (const changed of [
      { ...pins, fork: second },
      { ...pins, rules: digest("next") },
    ]) {
      NodeAssert.throws(() => selectParts(bindParts(history, changed, split), approved), /stale/);
    }
    const renamed = bindParts(history, pins, [
      { ...split[0], target: "renamed" },
      ...split.slice(1),
    ]);
    NodeAssert.notEqual(renamed[2].input, inventory[2].input);
    NodeAssert.equal(renamed[1].input, inventory[1].input);
  },
);

TestRunner.test(
  "[control:sync-shipment] leaves a partial release open and requires the second deployments after a version commit",
  async () => {
    const { recordShipment } = await import("./selection.mjs");
    const final = {
      ...release,
      followUpCommit: second,
      followUpTree: "c".repeat(40),
      artifacts: {
        ...release.artifacts,
        followUpModelCatalog: digest("catalog2"),
        followUpRelay: digest("relay2"),
        followUpOta: digest("ota2"),
      },
    };
    NodeAssert.deepEqual(resumeRelease(final, receipts), [
      "followUpModelCatalog",
      "followUpRelay",
      "followUpOta",
    ]);
    NodeAssert.throws(() => recordShipment(parts, choices, final, receipts), /incomplete/);
    const checks = ["followUpModelCatalog", "followUpRelay", "followUpOta"].map((channel) => ({
      ...receipts[0],
      channel,
      commit: second,
      tree: final.followUpTree,
      artifact: final.artifacts[channel],
      run: "check-" + channel,
    }));
    NodeAssert.deepEqual(resumeRelease(final, [...receipts, ...checks]), []);
    NodeAssert.throws(
      () => resumeRelease(final, [...receipts, { ...checks[0], tree: release.tree }]),
      /mismatch/,
    );
    NodeAssert.throws(
      () => resumeRelease({ ...final, followUpTree: undefined }, receipts),
      /invalid follow-up/,
    );
    NodeAssert.throws(
      () => resumeRelease({ ...final, followUpCommit: undefined }, receipts),
      /invalid follow-up/,
    );
    NodeAssert.deepEqual(resumeRelease(final, [...receipts, ...checks.slice(1)]), [
      "followUpModelCatalog",
    ]);
    NodeAssert.throws(
      () => resumeRelease(final, [...receipts, { ...checks[0], artifact: digest("modelCatalog") }]),
      /mismatch/,
    );
    const pending = [choices[0], { ...decision(nitro, "defer"), review: "pending" }, choices[2]];
    NodeAssert.deepEqual(selectParts(parts, pending), [ios, later]);
    NodeAssert.throws(
      () => selectParts(parts, [{ ...choices[0], review: "pending" }, ...choices.slice(1)]),
      /invalid review/,
    );
    NodeAssert.throws(() => selectionDigest(pending), /pending review/);
    NodeAssert.throws(() => recordShipment(parts, pending, release, receipts), /pending review/);
    const deferred = [choices[0], decision(nitro, "defer"), choices[2]];
    const approved = selectionDigest(deferred);
    const partial = recordShipment(
      parts,
      deferred,
      { ...release, selection: approved },
      receipts.map((receipt) => ({ ...receipt, selection: approved })),
    );
    NodeAssert.deepEqual(remainingParts(partial), [deferred[1]]);
    const revised = [choices[0], decision(nitro, "adapt"), choices[2]];
    NodeAssert.throws(() => recordShipment(parts, revised, release, receipts), /selection/);
    NodeAssert.throws(
      () =>
        recordShipment(
          parts,
          revised,
          { ...release, selection: selectionDigest(revised) },
          receipts,
        ),
      /receipt mismatch/,
    );
    const saved = recordShipment(parts, choices, release, receipts);
    NodeAssert.deepEqual(
      recordShipment(parts, saved.toReversed(), release, receipts),
      saved.toReversed(),
    );
    NodeAssert.equal(saved[0].shippedIn, first);
    NodeAssert.equal(saved[1].shippedIn, undefined);
    NodeAssert.deepEqual(remainingParts(saved), []);
    const next = [saved[0], saved[1], choices[2]];
    NodeAssert.deepEqual(selectParts(parts, next), [later]);
    NodeAssert.throws(
      () => selectParts(parts, [{ ...saved[0], shippedIn: "unknown" }, ...saved.slice(1)]),
      /invalid shipment/,
    );
  },
);
