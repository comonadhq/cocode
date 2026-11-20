#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const ACTION_DIRS = [".github/workflows", ".github/actions"];
const USES_KEY = /^\s*(?:-\s+)?uses:\s*(.*?)\s*$/;
const LOCAL_REF = /^["']?\.\//;
const PINNED_REF = /^(["']?)[^\s"'@]+@[0-9a-f]{40}\1\s+#\s*\S/;

export function findUnpinnedUses(files) {
  return files.flatMap(({ path, text }) =>
    text.split("\n").flatMap((line, index) => {
      const ref = USES_KEY.exec(line)?.[1];
      if (ref === undefined || LOCAL_REF.test(ref) || PINNED_REF.test(ref)) return [];
      return [{ path, line: index + 1, ref }];
    }),
  );
}

function readActionFiles(root) {
  return ACTION_DIRS.flatMap((dir) => {
    const absolute = NodePath.join(root, dir);
    if (!NodeFS.existsSync(absolute)) return [];
    return NodeFS.readdirSync(absolute, { recursive: true, encoding: "utf8" })
      .filter((entry) => /\.ya?ml$/.test(entry))
      .map((entry) => NodePath.posix.join(dir, entry.split(NodePath.sep).join("/")));
  })
    .toSorted()
    .map((path) => ({ path, text: NodeFS.readFileSync(NodePath.join(root, path), "utf8") }));
}

function main() {
  const root = NodePath.resolve(
    process.argv[2] ??
      NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), ".."),
  );
  const unpinned = findUnpinnedUses(readActionFiles(root));
  if (unpinned.length === 0) {
    process.stdout.write("action-pins-check: clean\n");
    process.exit(0);
  }
  process.stderr.write(
    `action-pins-check: ${unpinned.length} remote uses: ref(s) not pinned as <40-hex sha> # <version>\n`,
  );
  for (const { path, line, ref } of unpinned) process.stderr.write(`${path}:${line}: ${ref}\n`);
  process.exit(1);
}

const invokedPath = process.argv[1] ? NodePath.resolve(process.argv[1]) : "";
if (invokedPath === NodeURL.fileURLToPath(import.meta.url)) {
  main();
}
