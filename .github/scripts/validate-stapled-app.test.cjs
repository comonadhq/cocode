const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const script = path.join(__dirname, "validate-stapled-app.sh");

function run(xcrunBody) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stapler-validate-"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "xcrun"), `#!/bin/bash\n${xcrunBody}\n`, { mode: 0o755 });
  return spawnSync("bash", [script, path.join(root, "CoCode.app")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STAPLER_VALIDATE_RETRY_DELAY: "0",
    },
  });
}

test("retries a dropped CloudKit ticket lookup", () => {
  const result = run(`
    count_file="\$(dirname "\$0")/count"
    count=0
    [[ -f "\$count_file" ]] && count="\$(cat "\$count_file")"
    count=\$((count + 1))
    printf '%s' "\$count" > "\$count_file"
    if [[ "\$count" -lt 3 ]]; then
      echo "The validate action failed! Error 68." >&2
      echo "The network connection was lost." >&2
      exit 68
    fi
    echo "The validate action worked!"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /The validate action worked!/);
  assert.match(result.stderr, /retrying \(attempt 3 of 3\)/);
});

test("does not retry a missing staple", () => {
  const result = run(`
    echo "CoCode.app does not have a ticket stapled to it." >&2
    exit 65
  `);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stapler validate failed/);
  assert.doesNotMatch(result.stderr, /retrying/);
});
