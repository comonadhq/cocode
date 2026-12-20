// oxlint-disable effecttsgo/node-builtin-import -- one-time home directory rename runs before the Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export const LEGACY_HOME_DIRECTORY_NAME = ".t3";
const HOME_DIRECTORY_NAME = ".cocode";
const LEGACY_ENV_PREFIX = "T3CODE_";
const ENV_PREFIX = "COCODE_";
export const LEGACY_PROJECT_FILE_NAME = "t3.json";

export function applyLegacyEnv(env: NodeJS.ProcessEnv): string[] {
  const applied: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(LEGACY_ENV_PREFIX) || value === undefined) continue;
    const nextKey = ENV_PREFIX + key.slice(LEGACY_ENV_PREFIX.length);
    if (env[nextKey] === undefined || env[nextKey] === "") {
      env[nextKey] = value;
      applied.push(nextKey);
    }
  }
  return applied;
}

export type HomeMigrationResult =
  | { readonly status: "migrated"; readonly from: string; readonly to: string }
  | { readonly status: "current-exists" }
  | { readonly status: "no-legacy" }
  | { readonly status: "both-exist"; readonly legacy: string; readonly current: string };

export function migrateLegacyHomeDirectory(
  homeDirectory: string,
  fs: Pick<typeof NodeFS, "existsSync" | "renameSync"> = NodeFS,
): HomeMigrationResult {
  const from = NodePath.join(homeDirectory, LEGACY_HOME_DIRECTORY_NAME);
  const to = NodePath.join(homeDirectory, HOME_DIRECTORY_NAME);
  const legacyExists = fs.existsSync(from);
  const currentExists = fs.existsSync(to);
  if (!legacyExists) return { status: "no-legacy" };
  if (currentExists) return { status: "both-exist", legacy: from, current: to };
  fs.renameSync(from, to);
  relocateLegacyHomeReferences(from, to);
  return { status: "migrated", from, to };
}

const HOME_TEXT_FILES = [
  "userdata/settings.json",
  "userdata/keybindings.json",
  "dev/settings.json",
  "dev/keybindings.json",
];
const HOME_SQLITE_FILES = [
  "userdata/statev2.sqlite",
  "userdata/state.sqlite",
  "dev/statev2.sqlite",
  "dev/state.sqlite",
];

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function rewriteTextFile(filePath: string, from: string, to: string): void {
  if (!NodeFS.existsSync(filePath)) return;
  const text = NodeFS.readFileSync(filePath, "utf8");
  if (!text.includes(from)) return;
  NodeFS.writeFileSync(filePath, text.replaceAll(from, to));
}

function isTextColumn(declaredType: string): boolean {
  const type = declaredType.toUpperCase();
  return !(
    type.includes("INT") ||
    type.includes("REAL") ||
    type.includes("FLOA") ||
    type.includes("DOUB") ||
    type.includes("BLOB") ||
    type.includes("NUM")
  );
}

function rewriteSqliteText(dbPath: string, from: string, to: string): void {
  if (!NodeFS.existsSync(dbPath)) return;
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as unknown as ReadonlyArray<{ name: string }>;
    for (const table of tables) {
      const columns = db
        .prepare(`PRAGMA table_info(${quoteIdent(table.name)})`)
        .all() as unknown as ReadonlyArray<{
        name: string;
        type: string;
      }>;
      for (const column of columns) {
        if (!isTextColumn(column.type)) continue;
        const ident = quoteIdent(column.name);
        db.prepare(
          `UPDATE ${quoteIdent(table.name)} SET ${ident} = replace(${ident}, ?, ?) WHERE instr(${ident}, ?) > 0`,
        ).run(from, to, from);
      }
    }
  } finally {
    db.close();
  }
}

function rewriteGitdirLink(worktreePath: string, from: string, to: string): void {
  const gitFile = NodePath.join(worktreePath, ".git");
  if (!NodeFS.existsSync(gitFile) || !NodeFS.statSync(gitFile).isFile()) return;
  const original = NodeFS.readFileSync(gitFile, "utf8");
  const updated = original.includes(from) ? original.replaceAll(from, to) : original;
  if (updated !== original) NodeFS.writeFileSync(gitFile, updated);
  const admin = /^gitdir:\s*(.+)\s*$/m.exec(updated)?.[1]?.trim();
  if (admin === undefined) return;
  const gitdirFile = NodePath.join(admin, "gitdir");
  if (!NodeFS.existsSync(gitdirFile)) return;
  const backlink = NodeFS.readFileSync(gitdirFile, "utf8");
  if (!backlink.includes(from)) return;
  NodeFS.writeFileSync(gitdirFile, backlink.replaceAll(from, to));
}

function walkWorktrees(directory: string, from: string, to: string, depth: number): void {
  if (depth > 3 || !NodeFS.existsSync(directory)) return;
  for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === ".git") continue;
    const child = NodePath.join(directory, entry.name);
    const gitFile = NodePath.join(child, ".git");
    if (NodeFS.existsSync(gitFile) && NodeFS.statSync(gitFile).isFile()) {
      rewriteGitdirLink(child, from, to);
      continue;
    }
    walkWorktrees(child, from, to, depth + 1);
  }
}

function configuredWorktreeRoots(home: string): string[] {
  const roots = [NodePath.join(home, "worktrees")];
  for (const relative of ["userdata/settings.json", "dev/settings.json"]) {
    const filePath = NodePath.join(home, relative);
    if (!NodeFS.existsSync(filePath)) continue;
    try {
      const parsed: unknown = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null) continue;
      const record = parsed as {
        worktreesDirectory?: unknown;
        previousWorktreesDirectories?: unknown;
      };
      const candidates = [
        record.worktreesDirectory,
        ...(Array.isArray(record.previousWorktreesDirectories)
          ? record.previousWorktreesDirectories
          : []),
      ];
      for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.startsWith(home)) roots.push(candidate);
      }
    } catch {
      // Settings that do not parse still had their raw text rewritten.
    }
  }
  return roots;
}

/** Rewrite absolute paths and git worktree backlinks after ~/.t3 moves to ~/.cocode. */
function relocateLegacyHomeReferences(from: string, to: string): void {
  try {
    for (const relative of HOME_TEXT_FILES) {
      rewriteTextFile(NodePath.join(to, relative), from, to);
    }
    for (const relative of HOME_SQLITE_FILES) {
      rewriteSqliteText(NodePath.join(to, relative), from, to);
    }
    for (const root of configuredWorktreeRoots(to)) {
      walkWorktrees(root, from, to, 0);
    }
  } catch (cause) {
    process.stderr.write(
      `CoCode renamed ${from} to ${to}, but some stored paths still use the previous location: ${String(cause)}\n`,
    );
  }
}

export function legacySafeStorageAppName(currentAppName: string): string {
  return currentAppName.replace(/^CoCode/, "T3 Code");
}

/** Earlier safeStorage app names, newest first. Stable "CoCode" used to be "CoCode Beta". */
export function previousSafeStorageAppNames(currentAppName: string): readonly string[] {
  const names: string[] = [];
  const push = (name: string) => {
    if (name !== currentAppName && !names.includes(name)) names.push(name);
  };
  if (currentAppName === "CoCode") {
    push("CoCode Beta");
    push(legacySafeStorageAppName("CoCode Beta"));
  }
  push(legacySafeStorageAppName(currentAppName));
  return names;
}

export function safeStorageKeychainItem(appName: string): {
  readonly service: string;
  readonly account: string;
} {
  return { service: `${appName} Safe Storage`, account: appName };
}

/** Copy unset COCODE_* env from T3CODE_* and rename ~/.t3 to ~/.cocode when it is the home in use. */
export function prepareProcessLegacyIdentity(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory: string = NodeOS.homedir(),
  fs: Pick<typeof NodeFS, "existsSync" | "renameSync"> = NodeFS,
): HomeMigrationResult | { readonly status: "explicit-home" } {
  applyLegacyEnv(env);
  const legacyHome = NodePath.join(homeDirectory, LEGACY_HOME_DIRECTORY_NAME);
  const currentHome = NodePath.join(homeDirectory, HOME_DIRECTORY_NAME);
  const configured = env.COCODE_HOME?.trim();
  const configuredIsLegacyDefault =
    configured !== undefined && NodePath.resolve(configured) === NodePath.resolve(legacyHome);
  if (configured !== undefined && !configuredIsLegacyDefault) {
    return { status: "explicit-home" };
  }
  const result = migrateLegacyHomeDirectory(homeDirectory, fs);
  if (
    configuredIsLegacyDefault &&
    (result.status === "migrated" || result.status === "current-exists")
  ) {
    env.COCODE_HOME = currentHome;
  }
  if (result.status === "both-exist") {
    process.stderr.write(
      `CoCode left ${result.legacy} in place because ${result.current} already exists.\n`,
    );
  }
  return result;
}
