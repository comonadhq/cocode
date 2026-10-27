// @effect-diagnostics nodeBuiltinImport:off - the keychain copy is a synchronous security(1) call before the app layer exists.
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

function copyLinuxSecret(currentAppName: string): void {
  const current = safeStorageKeychainItem(currentAppName);
  const present = NodeChildProcess.spawnSync(
    "secret-tool",
    ["lookup", "service", current.service, "account", current.account],
    { encoding: "utf8", timeout: 2000 },
  );
  if (present.status === 0 && present.stdout.length > 0) return;
  for (const previousAppName of previousSafeStorageAppNames(currentAppName)) {
    const legacy = safeStorageKeychainItem(previousAppName);
    if (current.service === legacy.service) continue;
    const legacySecret = NodeChildProcess.spawnSync(
      "secret-tool",
      ["lookup", "service", legacy.service, "account", legacy.account],
      { encoding: "utf8", timeout: 2000 },
    );
    if (legacySecret.status !== 0 || legacySecret.stdout.length === 0) continue;
    NodeChildProcess.spawnSync(
      "secret-tool",
      ["store", "--label", current.service, "service", current.service, "account", current.account],
      { input: legacySecret.stdout, encoding: "utf8", timeout: 2000 },
    );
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
