// @effect-diagnostics nodeBuiltinImport:off - one-time home directory rename runs before the Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const LEGACY_HOME_DIRECTORY_NAME = ".t3";
export const HOME_DIRECTORY_NAME = ".cocode";
export const LEGACY_ENV_PREFIX = "T3CODE_";
export const ENV_PREFIX = "COCODE_";
export const LEGACY_PROJECT_FILE_NAME = "t3.json";
export const PROJECT_FILE_NAME = "cocode.json";
export const LEGACY_CREDENTIAL_OWNER = "t3";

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
  return { status: "migrated", from, to };
}

export function legacySafeStorageAppName(currentAppName: string): string {
  return currentAppName.replace(/^CoCode/, "T3 Code");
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
