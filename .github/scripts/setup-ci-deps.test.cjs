const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const action = readFileSync(join(__dirname, "../actions/setup-ci-deps/action.yml"), "utf8");
const resolveStep = /      id: vp\n      shell: bash\n      run: \|\n((?:        .*\n|\n)+)/.exec(
  action,
)?.[1];
assert.ok(resolveStep, "Expected the Resolve Vite+ version step");

const manifest = {
  workspaces: { packages: ["packages/*"], catalog: { "vite-plus": "1.8.0" } },
  engines: { node: "26.13.1" },
  packageManager: "bun@1.4.5",
};

function resolve(packageJson) {
  const directory = mkdtempSync(join(tmpdir(), "cocode-setup-ci-deps-"));
  const outputFile = join(directory, "output");
  writeFileSync(join(directory, "package.json"), JSON.stringify(packageJson));
  writeFileSync(outputFile, "");
  try {
    const result = spawnSync("bash", ["-c", resolveStep.replace(/^        /gm, "")], {
      cwd: directory,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: outputFile },
    });
    assert.ifError(result.error);
    return { status: result.status, output: readFileSync(outputFile, "utf8") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("[control:ci-install-cache-key] the Vite+ home key names the Vite+, Node.js and Bun versions from package.json", () => {
  assert.deepEqual(resolve(manifest), {
    status: 0,
    output: "version=1.8.0\nnode=26.13.1\nbun=1.4.5\n",
  });
});

for (const [label, packageJson] of [
  ["no vite-plus catalog entry", { ...manifest, workspaces: { packages: ["packages/*"] } }],
  ["a packageManager other than Bun", { ...manifest, packageManager: "npm@11.6.0" }],
]) {
  test(`resolving the Vite+ home key fails for ${label}`, () => {
    assert.equal(resolve(packageJson).status, 1);
  });
}
