import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "./browserProfile.ts";

export const BROWSER_EXTENSION_MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
export const BROWSER_EXTENSION_MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const BROWSER_EXTENSION_MAX_FILE_COUNT = 5_000;
const BROWSER_EXTENSION_MAX_BASE64_LENGTH =
  Math.ceil(BROWSER_EXTENSION_MAX_ARCHIVE_BYTES / 3) * 4 + 1_000_000;

const CHROME_EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

export const BrowserExtensionId = Schema.String.check(
  Schema.isPattern(CHROME_EXTENSION_ID_PATTERN),
);
export type BrowserExtensionId = typeof BrowserExtensionId.Type;

export const BrowserExtensionSourceKind = Schema.Literals([
  "unpacked",
  "zip",
  "crx",
  "chrome-web-store",
]);
export type BrowserExtensionSourceKind = typeof BrowserExtensionSourceKind.Type;

export const BrowserExtensionSourceInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chrome-web-store"),
    storeInput: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("archive"),
    fileName: TrimmedNonEmptyString,
    format: Schema.Literals(["zip", "crx"]),
    bytesBase64: Schema.String.check(Schema.isMaxLength(BROWSER_EXTENSION_MAX_BASE64_LENGTH)),
  }),
  Schema.Struct({
    kind: Schema.Literal("unpacked"),
    directoryPath: TrimmedNonEmptyString,
  }),
]);
export type BrowserExtensionSourceInput = typeof BrowserExtensionSourceInput.Type;

export interface BrowserExtensionPermissionSummary {
  readonly permissions: ReadonlyArray<string>;
  readonly optionalPermissions: ReadonlyArray<string>;
  readonly hostPermissions: ReadonlyArray<string>;
}

export const StagedBrowserExtension = Schema.Struct({
  stagingToken: TrimmedNonEmptyString,
  extensionId: BrowserExtensionId,
  name: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  sourceKind: BrowserExtensionSourceKind,
  storeId: Schema.optionalKey(BrowserExtensionId),
  artifactSha256: TrimmedNonEmptyString,
  permissions: Schema.Array(Schema.String),
  optionalPermissions: Schema.Array(Schema.String),
  hostPermissions: Schema.Array(Schema.String),
  existingVersion: Schema.optionalKey(TrimmedNonEmptyString),
  expandedPermissions: Schema.Array(Schema.String),
  expandedHostPermissions: Schema.Array(Schema.String),
  requiresConfirmation: Schema.Boolean,
});
export type StagedBrowserExtension = typeof StagedBrowserExtension.Type;

export const InstalledBrowserExtension = Schema.Struct({
  extensionId: BrowserExtensionId,
  name: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  manifestVersion: Schema.Literal(3),
  sourceKind: BrowserExtensionSourceKind,
  storeId: Schema.optionalKey(BrowserExtensionId),
  artifactSha256: TrimmedNonEmptyString,
  installedAt: TrimmedNonEmptyString,
  permissions: Schema.Array(Schema.String),
  optionalPermissions: Schema.Array(Schema.String),
  hostPermissions: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  loadError: Schema.optionalKey(Schema.String),
});
export type InstalledBrowserExtension = typeof InstalledBrowserExtension.Type;

export const BrowserExtensionListResult = Schema.Struct({
  extensions: Schema.Array(InstalledBrowserExtension),
});
export type BrowserExtensionListResult = typeof BrowserExtensionListResult.Type;

export const BrowserExtensionListInput = Schema.Struct({
  profileId: BrowserProfileId,
});
export type BrowserExtensionListInput = typeof BrowserExtensionListInput.Type;

export const BrowserExtensionStageInput = Schema.Struct({
  profileId: BrowserProfileId,
  source: BrowserExtensionSourceInput,
});
export type BrowserExtensionStageInput = typeof BrowserExtensionStageInput.Type;

export const BrowserExtensionInstallInput = Schema.Struct({
  profileId: BrowserProfileId,
  stagingToken: TrimmedNonEmptyString,
});
export type BrowserExtensionInstallInput = typeof BrowserExtensionInstallInput.Type;

export const BrowserExtensionSetEnabledInput = Schema.Struct({
  profileId: BrowserProfileId,
  extensionId: BrowserExtensionId,
  enabled: Schema.Boolean,
});
export type BrowserExtensionSetEnabledInput = typeof BrowserExtensionSetEnabledInput.Type;

export const BrowserExtensionUninstallInput = Schema.Struct({
  profileId: BrowserProfileId,
  extensionId: BrowserExtensionId,
});
export type BrowserExtensionUninstallInput = typeof BrowserExtensionUninstallInput.Type;

export const BrowserExtensionUpdateInput = Schema.Struct({
  profileId: BrowserProfileId,
  extensionId: BrowserExtensionId,
});
export type BrowserExtensionUpdateInput = typeof BrowserExtensionUpdateInput.Type;

export const BrowserExtensionUpdateResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("up-to-date"),
    extension: InstalledBrowserExtension,
  }),
  Schema.Struct({
    status: Schema.Literal("updated"),
    extension: InstalledBrowserExtension,
  }),
  Schema.Struct({
    status: Schema.Literal("confirmation-required"),
    staged: StagedBrowserExtension,
  }),
]);
export type BrowserExtensionUpdateResult = typeof BrowserExtensionUpdateResult.Type;

export const BrowserExtensionErrorReason = Schema.Literals([
  "policy-denied",
  "incognito-unsupported",
  "invalid-source",
  "invalid-crx",
  "publisher-proof-missing",
  "manifest-unsupported",
  "unsafe-archive",
  "staging-expired",
  "not-found",
  "store-download-failed",
  "runtime-error",
]);
export type BrowserExtensionErrorReason = typeof BrowserExtensionErrorReason.Type;

export class BrowserExtensionError extends Schema.TaggedError<BrowserExtensionError>()(
  "BrowserExtensionError",
  {
    reason: BrowserExtensionErrorReason,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export function isExtensionEligibleProfileId(profileId: string): boolean {
  return profileId !== INCOGNITO_BROWSER_PROFILE_ID;
}

const CHROME_WEB_STORE_HOSTS = new Set(["chromewebstore.google.com", "chrome.google.com"]);

/**
 * Extracts a 32-character Chrome extension ID from a bare ID or an official Chrome Web Store
 * detail URL. Returns null for any other host, scheme, or malformed ID.
 */
export function parseChromeWebStoreInput(raw: string): { readonly extensionId: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (CHROME_EXTENSION_ID_PATTERN.test(trimmed)) {
    return { extensionId: trimmed };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !CHROME_WEB_STORE_HOSTS.has(parsed.hostname)) {
    return null;
  }
  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  const candidate =
    parsed.hostname === "chromewebstore.google.com"
      ? segments[0] === "detail"
        ? segments.at(-1)
        : undefined
      : segments[0] === "webstore" && segments[1] === "detail"
        ? segments.at(-1)
        : undefined;
  if (candidate === undefined || !CHROME_EXTENSION_ID_PATTERN.test(candidate)) {
    return null;
  }
  return { extensionId: candidate };
}

/**
 * Computes permissions and host permissions requested by `incoming` that were not already
 * present in `existing`. Preserves deduplicated input order.
 */
export function computeExpandedPermissions(
  existing: BrowserExtensionPermissionSummary | null,
  incoming: BrowserExtensionPermissionSummary,
): {
  readonly expandedPermissions: ReadonlyArray<string>;
  readonly expandedHostPermissions: ReadonlyArray<string>;
} {
  const existingPerms = new Set(existing?.permissions ?? []);
  const existingHosts = new Set(existing?.hostPermissions ?? []);
  const expandedPermissions = [...new Set(incoming.permissions)].filter(
    (perm) => !existingPerms.has(perm),
  );
  const expandedHostPermissions = [...new Set(incoming.hostPermissions)].filter(
    (host) => !existingHosts.has(host),
  );
  return { expandedPermissions, expandedHostPermissions };
}
