const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function fixture(t, { all, nonTest, exitCode = 0 }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cocode-pr-size-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "all"), all);
  fs.writeFileSync(path.join(directory, "nonTest"), nonTest);
  const calls = [];
  const messages = [];
  const nodeArgs = (args) => [
    "-e",
    'process.stdout.write(require("node:fs").readFileSync(process.argv[1])); process.exitCode = Number(process.argv[2]);',
    path.join(directory, args.includes("--") ? "nonTest" : "all"),
    String(exitCode),
  ];
  const git = {
    execFileSync(command, args, options) {
      assert.equal(command, "git");
      if (args[0] === "diff") {
        return childProcess.execFileSync(process.execPath, nodeArgs(args), options);
      }
      if (args[0] === "rev-parse") return "head-sha\n";
      assert.ok(args[0] === "fetch" || args[0] === "cat-file");
      return "";
    },
    spawn(command, args, options) {
      assert.equal(command, "git");
      assert.equal(args[0], "diff");
      return childProcess.spawn(process.execPath, nodeArgs(args), options);
    },
  };
  const source = fs.readFileSync(path.join(__dirname, "../workflows/pr-size.yml"), "utf8");
  const embedded = source.split("      - name: Sync PR size label\n")[1];
  assert.equal(typeof embedded, "string");
  const script = embedded.split("          script: |\n")[1];
  assert.equal(typeof script, "string");
  const body = script
    .split("\n")
    .map((line) => line.replace(/^ {12}/, ""))
    .join("\n");
  const run = () =>
    new vm.Script(`(async () => {\n${body}\n})()`).runInNewContext({
      require(name) {
        return name === "node:child_process" ? git : require(name);
      },
      process: {
        env: {
          PR_SIZE_LABELS_JSON: JSON.stringify(
            ["XS", "S", "M", "L", "XL", "XXL"].map((size) => ({ name: `size:${size}` })),
          ),
        },
      },
      context: {
        repo: { owner: "fixture", repo: "fixture" },
        payload: {
          pull_request: { number: 66, base: { sha: "base-sha" }, head: { sha: "head-sha" } },
        },
      },
      core: {
        info: (message) => messages.push(message),
        warning: (message) => messages.push(message),
      },
      github: {
        rest: {
          issues: {
            listLabelsOnIssue: async () => {
              calls.push("list");
              return { data: [{ name: "size:M" }, { name: "integration" }] };
            },
            removeLabel: async ({ name }) => calls.push(["remove", name]),
            addLabels: async ({ labels }) => calls.push(["add", Array.from(labels)]),
          },
        },
      },
    });
  return { run, calls, messages };
}

test("[control:int-pr-size-complete] labels the complete diff when numstat exceeds the sync buffer", async (t) => {
  const records = `1\t0\t${"long-path/".repeat(12)}source.ts\n`.repeat(12_000);
  const nonTest = `${records}${[2, 3, "old => new.ts"].join("\t")}\n-\t-\timage.png\n`;
  const all = `${nonTest}400\t600\ttest.ts\n`;
  assert.ok(Buffer.byteLength(nonTest) > 1024 * 1024);
  const result = fixture(t, { all, nonTest });
  await result.run();
  assert.deepEqual(result.calls, ["list", ["remove", "size:M"], ["add", ["size:XXL"]]]);
  assert.deepEqual(result.messages, [
    "PR #66: 12005 non-test lines, 1000 test lines, 12005 effective lines -> size:XXL (test lines excluded)",
  ]);
});

for (const row of [
  {
    name: "test-only",
    all: "10\t19\tfeature.test.ts\n",
    nonTest: "",
    label: "S",
    total: 29,
    tests: 29,
    kind: "test-only PR",
  },
  {
    name: "mixed",
    all: "4\t5\tfeature.ts\n500\t0\tfeature.test.ts\n",
    nonTest: "4\t5\tfeature.ts\n",
    label: "XS",
    total: 9,
    tests: 500,
    kind: "test lines excluded",
  },
  { name: "empty", all: "", nonTest: "", label: "XS", total: 0, tests: 0, kind: "no line changes" },
]) {
  test(`keeps the ${row.name} classification`, async (t) => {
    const result = fixture(t, row);
    await result.run();
    assert.deepEqual(result.calls, ["list", ["remove", "size:M"], ["add", [`size:${row.label}`]]]);
    assert.deepEqual(result.messages, [
      `PR #66: ${row.name === "mixed" ? row.total : 0} non-test lines, ${row.tests} test lines, ${row.total} effective lines -> size:${row.label} (${row.kind})`,
    ]);
  });
}

test("[control:int-pr-size-failure] does not publish a label after an incomplete Git diff", async (t) => {
  const result = fixture(t, {
    all: `${[2, 3, "partial.ts"].join("\t")}\n`,
    nonTest: "",
    exitCode: 7,
  });
  await assert.rejects(result.run());
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.messages, []);
});
