import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const cliArgument = process.argv[2];
if (!cliArgument) throw new Error("Pass the installed vercel@53.1.1 package directory.");
const cli = await NodeFSP.realpath(cliArgument);
const packageJson = JSON.parse(await NodeFSP.readFile(NodePath.join(cli, "package.json"), "utf8"));
NodeAssert.equal(packageJson.name, "vercel");
NodeAssert.equal(packageJson.version, "53.1.1");
const source = NodePath.join(cli, "dist/chunks/chunk-SPXTKMOV.js");
const exposed = NodePath.join(NodePath.dirname(source), `cocode-upload-check-${process.pid}.mjs`);
await NodeFSP.writeFile(
  exposed,
  (await NodeFSP.readFile(source, "utf8")) + "\nexport { require_utils10 as cocodeUtils };\n",
  { flag: "wx", mode: 0o600 },
);
try {
  const { cocodeUtils } = await import(NodeURL.pathToFileURL(exposed).href);
  const { ig } = await cocodeUtils().getVercelIgnore(root, false);
  const excludeApiTests = Object.fromEntries(
    [
      "apps/web/api/releases.ts",
      "apps/web/api/releases.test.ts",
      "apps/web/api/nested/example.test.ts",
      "bun.lock",
      "bunfig.toml",
      "patches/example@1.0.0.patch",
      "patches/empty-package/package.json",
      "apps/web/src/main.tsx",
    ].map((path) => [path, !ig.ignores(path)]),
  );
  NodeAssert.deepEqual(
    excludeApiTests,
    {
      "apps/web/api/releases.ts": true,
      "apps/web/api/releases.test.ts": false,
      "apps/web/api/nested/example.test.ts": false,
      "bun.lock": true,
      "bunfig.toml": true,
      "patches/example@1.0.0.patch": true,
      "patches/empty-package/package.json": true,
      "apps/web/src/main.tsx": true,
    },
    "[control:release-upload-membership] excludeApiTests preserves production sources and excludes API tests",
  );
  console.log(JSON.stringify(excludeApiTests, null, 2));
} finally {
  await NodeFSP.rm(exposed);
}
