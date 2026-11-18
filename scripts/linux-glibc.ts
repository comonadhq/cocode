// @effect-diagnostics nodeBuiltinImport:off - Electron Builder loads this from its Node packaging hook.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const UBUNTU_24_04_GLIBC = "2.39";
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const readelf = NodeUtil.promisify(NodeChildProcess.execFile);

function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function parseGlibcNeeds(output: string): string | undefined {
  let inNeeds = false;
  let minimum: string | undefined;
  for (const line of output.split("\n")) {
    if (line.startsWith("Version ")) inNeeds = line.startsWith("Version needs section ");
    if (!inNeeds) continue;
    const name = /\bName:\s+(GLIBC_\S+)/.exec(line)?.[1];
    // The glibc loader tolerates a missing weak version requirement.
    if (!name || /\bFlags:[^:]*\bWEAK\b/.test(line)) continue;
    const version =
      name === "GLIBC_ABI_DT_RELR" ? "2.36" : /^GLIBC_(\d+(?:\.\d+)+)$/.exec(name)?.[1];
    if (!version) throw new Error("Unhandled glibc requirement: " + name);
    if (minimum === undefined || compareVersions(version, minimum) > 0) minimum = version;
  }
  return minimum;
}

export async function scanGlibcNeeds(appOutDir: string): Promise<{
  minimum: string;
  elfCount: number;
}> {
  let minimum: string | undefined;
  let elfCount = 0;
  async function walk(directory: string): Promise<void> {
    const magic = Buffer.alloc(ELF_MAGIC.length);
    for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
      const file = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
        continue;
      }
      if (!entry.isFile()) continue;
      const handle = await NodeFSP.open(file, "r");
      let isElf: boolean;
      try {
        const { bytesRead } = await handle.read(magic, 0, magic.length, 0);
        isElf = bytesRead === magic.length && magic.equals(ELF_MAGIC);
      } finally {
        await handle.close();
      }
      if (!isElf) continue;
      elfCount++;
      try {
        const { stdout, stderr } = await readelf("readelf", ["--wide", "--version-info", file], {
          env: { LC_ALL: "C" },
          maxBuffer: 16 * 1024 * 1024,
        });
        if (stderr.trim()) throw new Error(stderr.trim());
        const required = parseGlibcNeeds(stdout);
        if (required && compareVersions(required, UBUNTU_24_04_GLIBC) > 0) {
          throw new Error(
            "requires GLIBC_" + required + ", exceeding build ceiling " + UBUNTU_24_04_GLIBC,
          );
        }
        if (required && (minimum === undefined || compareVersions(required, minimum) > 0))
          minimum = required;
      } catch (cause) {
        throw new Error(
          "Cannot validate glibc compatibility of " +
            file +
            ": " +
            (cause instanceof Error ? cause.message : String(cause)),
          { cause },
        );
      }
    }
  }
  await walk(appOutDir);
  if (minimum === undefined) throw new Error("No glibc requirements found in " + appOutDir);
  return { minimum, elfCount };
}

export async function validateLinuxPackage(context: {
  readonly appOutDir: string;
  readonly targets: ReadonlyArray<{
    readonly name: string;
    readonly options?: { depends?: string | string[] } | null;
  }>;
}) {
  const report = await scanGlibcNeeds(context.appOutDir);
  for (const target of context.targets) {
    if (target.name !== "deb") continue;
    const options = target.options;
    if (!options || !Array.isArray(options.depends)) {
      throw new Error("The Debian target needs a list of package dependencies.");
    }
    options.depends = [
      ...options.depends.filter((dependency) => !/^libc6(?: |$)/.test(dependency)),
      "libc6 (>= " + report.minimum + ")",
    ];
  }
  return report;
}
