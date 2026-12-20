import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

function rebuild({ linked, relative }) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ghostty rebuild "));
  try {
    const script = "apps/web/scripts/build-libghostty-wasm.sh";
    const source = NodePath.join(root, "checkout");
    const tools = NodePath.join(root, "build tools");
    for (const dir of ["apps/web/scripts", "native/libghostty-vt", "checkout", "build tools"]) {
      NodeFS.mkdirSync(NodePath.join(root, dir), { recursive: true });
    }
    NodeFS.copyFileSync(
      NodePath.join(import.meta.dirname, "..", script),
      NodePath.join(root, script),
    );
    NodeFS.writeFileSync(NodePath.join(root, "native/libghostty-vt/VERSION"), "test-revision\n");
    if (linked)
      NodeFS.writeFileSync(NodePath.join(source, ".git"), "gitdir: ../git/worktrees/checkout\n");
    else NodeFS.mkdirSync(NodePath.join(source, ".git"));
    NodeFS.writeFileSync(
      NodePath.join(tools, "git"),
      '#!/bin/bash\n[[ "$*" == "-C $GHOSTTY_SOURCE_DIR rev-parse HEAD" ]] || exit 2\necho test-revision\n',
      { mode: 0o755 },
    );
    NodeFS.writeFileSync(
      NodePath.join(tools, "zig"),
      `#!/bin/bash
set -eu
case "$1" in
  build)
    [[ "$PWD" -ef "$GHOSTTY_SOURCE_DIR" ]]
    mkdir -p "\${!#}/bin"
    echo terminal > "\${!#}/bin/ghostty-vt.wasm"
    ;;
  build-exe)
    output="\${!#}"
    echo helper > "\${output#-femit-bin=}"
    ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );
    const result = NodeChildProcess.spawnSync("bash", [script], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${tools}:${process.env.PATH}`,
        GHOSTTY_SOURCE_DIR: source,
        GHOSTTY_ZIG: relative ? "./build tools/zig" : NodePath.join(tools, "zig"),
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return ["ghostty-vt", "ghostty-write-pty"].map((name) =>
      NodeFS.readFileSync(
        NodePath.join(root, "packages/terminal-ghostty/src/vendor", `${name}.wasm`),
        "utf8",
      ),
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

it("[control:sync-fix-52348] runs a relative Zig executable from both build directories", () => {
  expect(rebuild({ linked: false, relative: true })).toEqual(["terminal\n", "helper\n"]);
});

it("[control:sync-fix-52349] reuses a linked Ghostty checkout without cloning", () => {
  expect(rebuild({ linked: true, relative: false })).toEqual(["terminal\n", "helper\n"]);
});
