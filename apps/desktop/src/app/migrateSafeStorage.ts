// oxlint-disable effecttsgo/node-builtin-import -- the keychain copy is a synchronous security(1) call before the app layer exists.
import * as NodeChildProcess from "node:child_process";

import {
  previousSafeStorageAppNames,
  safeStorageKeychainItem,
} from "@cocode/shared/legacyIdentity";

function copyDarwinKeychain(currentAppName: string): void {
  const current = safeStorageKeychainItem(currentAppName);
  const present = NodeChildProcess.spawnSync(
    "security",
    ["find-generic-password", "-s", current.service, "-a", current.account],
    { stdio: "ignore", timeout: 2000 },
  );
  if (present.status === 0) return;
  for (const previousAppName of previousSafeStorageAppNames(currentAppName)) {
    const legacy = safeStorageKeychainItem(previousAppName);
    if (current.service === legacy.service) continue;
    const password = NodeChildProcess.spawnSync(
      "security",
      ["find-generic-password", "-s", legacy.service, "-a", legacy.account, "-w"],
      { encoding: "utf8", timeout: 2000 },
    );
    if (password.status !== 0 || password.stdout.length === 0) continue;
    NodeChildProcess.spawnSync(
      "security",
      [
        "add-generic-password",
        "-s",
        current.service,
        "-a",
        current.account,
        "-w",
        password.stdout.replace(/\n$/, ""),
        "-U",
      ],
      { stdio: "ignore", timeout: 2000 },
    );
    return;
  }
}

/** Chromium's libsecret key is the `application` attribute, not the macOS service/account pair. */
export function linuxSafeStorageLookupArgs(appName: string): readonly string[] {
  return ["lookup", "application", appName];
}

export function linuxSafeStorageStoreArgs(appName: string): readonly string[] {
  return ["store", "--label", `${appName} Safe Storage`, "application", appName];
}

function copyLinuxSecret(currentAppName: string): void {
  const present = NodeChildProcess.spawnSync(
    "secret-tool",
    linuxSafeStorageLookupArgs(currentAppName),
    {
      encoding: "utf8",
      timeout: 2000,
    },
  );
  if (present.status === 0 && present.stdout.length > 0) return;
  for (const previousAppName of previousSafeStorageAppNames(currentAppName)) {
    const legacySecret = NodeChildProcess.spawnSync(
      "secret-tool",
      linuxSafeStorageLookupArgs(previousAppName),
      { encoding: "utf8", timeout: 2000 },
    );
    if (legacySecret.status !== 0 || legacySecret.stdout.length === 0) continue;
    const secret = legacySecret.stdout.replace(/\n$/, "");
    if (secret.length === 0) continue;
    NodeChildProcess.spawnSync("secret-tool", linuxSafeStorageStoreArgs(currentAppName), {
      input: secret,
      encoding: "utf8",
      timeout: 2000,
    });
    return;
  }
}

/** Copy the Chromium safeStorage key from the previous app name. Runs after setName and before ready. */
export function migrateSafeStorageKeychain(
  currentAppName: string,
  platform: NodeJS.Platform,
): void {
  if (process.env.VITEST === "true") return;
  if (platform === "darwin") copyDarwinKeychain(currentAppName);
  if (platform === "linux") copyLinuxSecret(currentAppName);
}
