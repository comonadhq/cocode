// oxlint-disable effecttsgo/node-builtin-import -- Reads local extension icons and coordinates Electron BrowserWindow/ipcMain/ServiceWorkerMain APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  BROWSER_EXTENSION_MAX_ICON_BYTES,
  BrowserExtensionError,
  type BrowserExtensionId,
  type BrowserExtensionPopupAnchor,
  type BrowserExtensionRuntimeAction,
  type BrowserExtensionTriggerActionResult,
  type InstalledBrowserExtension,
  normalizeExtensionRelativePath,
} from "@cocode/contracts/browserExtension";
import type { DesktopPreviewExtensionStateChangeEvent } from "@cocode/contracts/ipc";
import {
  BrowserWindow,
  Notification,
  ipcMain,
  nativeImage,
  screen,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type ServiceWorkerMain,
  type Session,
  type WebContents,
} from "electron";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopNativeMessaging from "./DesktopNativeMessaging.ts";
import {
  EXTENSION_CALL_CHANNEL,
  EXTENSION_EVENT_CHANNEL,
  EXTENSION_NATIVE_CONNECT_CHANNEL,
  EXTENSION_NATIVE_DISCONNECT_CHANNEL,
  EXTENSION_NATIVE_EVENT_CHANNEL,
  EXTENSION_NATIVE_POST_CHANNEL,
  EXTENSION_POPUP_RESIZE_CHANNEL,
  type ExtensionCallRequest,
  type ExtensionCallResponse,
  type ExtensionEventMessage,
  type ExtensionImageBitmapPayload,
  type ExtensionNativeEventMessage,
  type ExtensionPopupResizeMessage,
} from "./ExtensionPreloadProtocol.ts";
import * as PreviewManager from "./Manager.ts";

const EXTENSION_WINDOW_ID = 1;
const POPUP_MIN_WIDTH = 240;
const POPUP_MAX_WIDTH = 800;
const POPUP_MIN_HEIGHT = 120;
const POPUP_MAX_HEIGHT = 600;
const POPUP_DEFAULT_WIDTH = 380;
const POPUP_DEFAULT_HEIGHT = 520;
const MAX_BADGE_TEXT_LENGTH = 16;
const MAX_CONTEXT_MENUS_PER_EXTENSION = 64;

const NAMED_COMMAND_KEYS: Readonly<Record<string, readonly [string, string]>> = {
  comma: [",", "Comma"],
  period: [".", "Period"],
  space: [" ", "Space"],
  home: ["Home", "Home"],
  end: ["End", "End"],
  pageup: ["PageUp", "PageUp"],
  pagedown: ["PageDown", "PageDown"],
  insert: ["Insert", "Insert"],
  delete: ["Delete", "Delete"],
  up: ["ArrowUp", "ArrowUp"],
  down: ["ArrowDown", "ArrowDown"],
  left: ["ArrowLeft", "ArrowLeft"],
  right: ["ArrowRight", "ArrowRight"],
  tab: ["Tab", "Tab"],
  medianexttrack: ["MediaTrackNext", "MediaTrackNext"],
  mediaplaypause: ["MediaPlayPause", "MediaPlayPause"],
  mediaprevtrack: ["MediaTrackPrevious", "MediaTrackPrevious"],
  mediastop: ["MediaStop", "MediaStop"],
};

const matchesChromeCommandShortcut = (
  suggestedKey: string,
  input: Pick<Electron.Input, "key" | "code" | "meta" | "control" | "alt" | "shift">,
  platform: NodeJS.Platform,
): boolean => {
  const parts = suggestedKey
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return false;
  let wantMeta = false;
  let wantControl = false;
  let wantAlt = false;
  let wantShift = false;
  let keyToken: string | null = null;
  for (const rawPart of parts) {
    const lower = rawPart.toLowerCase();
    if (lower === "command" || lower === "cmd") {
      if (platform === "darwin") wantMeta = true;
      else wantControl = true;
    } else if (lower === "ctrl") {
      // Chrome MV3 maps Ctrl in default suggested_key to Command on macOS; MacCtrl targets Control.
      if (platform === "darwin") wantMeta = true;
      else wantControl = true;
    } else if (lower === "macctrl") {
      if (platform !== "darwin") return false;
      wantControl = true;
    } else if (lower === "alt" || lower === "option") {
      wantAlt = true;
    } else if (lower === "shift") {
      wantShift = true;
    } else {
      if (keyToken !== null) return false;
      keyToken = rawPart;
    }
  }
  if (keyToken === null) return false;
  if (
    input.meta !== wantMeta ||
    input.control !== wantControl ||
    input.alt !== wantAlt ||
    input.shift !== wantShift
  ) {
    return false;
  }
  if (/^[A-Za-z]$/.test(keyToken)) {
    const upper = keyToken.toUpperCase();
    return input.code === `Key${upper}` || input.key.toUpperCase() === upper;
  }
  if (/^[0-9]$/.test(keyToken)) {
    return input.code === `Digit${keyToken}` || input.key === keyToken;
  }
  if (/^F([1-9]|1[0-2])$/i.test(keyToken)) {
    const upper = keyToken.toUpperCase();
    return input.code.toUpperCase() === upper || input.key.toUpperCase() === upper;
  }
  const named = NAMED_COMMAND_KEYS[keyToken.toLowerCase()];
  if (named !== undefined) {
    const [expectedKey, expectedCode] = named;
    return input.code === expectedCode || input.key.toLowerCase() === expectedKey.toLowerCase();
  }
  return input.key.toLowerCase() === keyToken.toLowerCase();
};
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(Math.round(value), min), max);

function parseExtensionOriginId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "chrome-extension:") return null;
    const id = parsed.hostname.toLowerCase();
    return EXTENSION_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

const parseOriginMatchPattern = (
  raw: string,
): { readonly scheme: string; readonly host: string; readonly path: string } | null => {
  const trimmed = raw.trim();
  if (trimmed === "<all_urls>") {
    return { scheme: "<all_urls>", host: "*", path: "/*" };
  }
  const match = /^(\*|https?|ftp|ws|wss|file):\/\/([^/]*)(\/.*)?$/i.exec(trimmed);
  if (match === null) return null;
  return {
    scheme: match[1]!.toLowerCase(),
    host: match[2]!.toLowerCase().replace(/:\d+$/, ""),
    path: match[3] ?? "/*",
  };
};

const matchesHostPermissionPattern = (grantedRaw: string, requestedRaw: string): boolean => {
  if (grantedRaw.trim() === requestedRaw.trim()) return true;
  const granted = parseOriginMatchPattern(grantedRaw);
  const requested = parseOriginMatchPattern(requestedRaw);
  if (granted === null || requested === null) return false;
  if (granted.scheme === "<all_urls>") {
    if (
      requested.scheme !== "<all_urls>" &&
      requested.scheme !== "*" &&
      requested.scheme !== "http" &&
      requested.scheme !== "https" &&
      requested.scheme !== "ftp" &&
      requested.scheme !== "ws" &&
      requested.scheme !== "wss" &&
      requested.scheme !== "file"
    ) {
      return false;
    }
  } else if (granted.scheme === "*") {
    if (requested.scheme !== "*" && requested.scheme !== "http" && requested.scheme !== "https") {
      return false;
    }
  } else if (granted.scheme !== requested.scheme) {
    return false;
  }
  if (granted.host !== "*") {
    if (granted.host.startsWith("*.")) {
      const suffix = granted.host.slice(2);
      if (
        requested.host !== suffix &&
        !requested.host.endsWith(`.${suffix}`) &&
        requested.host !== granted.host
      ) {
        return false;
      }
    } else if (granted.host !== requested.host) {
      return false;
    }
  }
  if (granted.path === "/*" || granted.path === "/**") return true;
  if (granted.path === requested.path) return true;
  const regexBody = granted.path
    .split("*")
    .map((segment) => segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regexBody}$`).test(requested.path);
};

const extensionHasPermissions = (
  installed: InstalledBrowserExtension,
  query: Record<string, unknown>,
): boolean => {
  const requestedPerms = Array.isArray(query["permissions"])
    ? query["permissions"].filter((entry): entry is string => typeof entry === "string")
    : [];
  if (requestedPerms.length > 0) {
    const grantedPerms = new Set(installed.permissions);
    if (!requestedPerms.every((perm) => grantedPerms.has(perm))) {
      return false;
    }
  }
  const requestedOrigins = Array.isArray(query["origins"])
    ? query["origins"].filter((entry): entry is string => typeof entry === "string")
    : [];
  if (requestedOrigins.length > 0) {
    if (
      !requestedOrigins.every((origin) =>
        installed.hostPermissions.some((granted) => matchesHostPermissionPattern(granted, origin)),
      )
    ) {
      return false;
    }
  }
  return true;
};

export function validateExtensionTargetUrl(
  rawUrl: string,
  callerExtensionId: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "URL cannot be empty." };
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    const relative = normalizeExtensionRelativePath(trimmed, { allowSuffix: true });
    if (relative === null) {
      return { ok: false, error: `Blocked invalid extension relative URL "${trimmed}".` };
    }
    return { ok: true, url: `chrome-extension://${callerExtensionId}/${relative}` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `Invalid URL "${trimmed}".` };
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }
  if (parsed.protocol === "chrome-extension:") {
    if (parsed.hostname.toLowerCase() !== callerExtensionId.toLowerCase()) {
      return {
        ok: false,
        error: "Extensions may only open pages belonging to their own extension origin.",
      };
    }
    const rawRel = `${parsed.pathname.replace(/^\/+/, "")}${parsed.search}${parsed.hash}`;
    const safeRel = normalizeExtensionRelativePath(rawRel, { allowSuffix: true });
    if (safeRel === null) {
      return { ok: false, error: `Blocked invalid extension page path "${rawRel}".` };
    }
    return { ok: true, url: `chrome-extension://${callerExtensionId}/${safeRel}` };
  }
  return { ok: false, error: `Protocol "${parsed.protocol}" is not permitted for extension tabs.` };
}

export function computeAnchoredPopupBounds(input: {
  readonly anchor?: BrowserExtensionPopupAnchor;
  readonly mainWindowBounds: Electron.Rectangle;
  readonly workArea: Electron.Rectangle;
  readonly width: number;
  readonly height: number;
  readonly zoomFactor?: number;
}): Electron.Rectangle {
  const width = clamp(input.width, POPUP_MIN_WIDTH, POPUP_MAX_WIDTH);
  const height = clamp(input.height, POPUP_MIN_HEIGHT, POPUP_MAX_HEIGHT);
  const scale =
    input.zoomFactor !== undefined && Number.isFinite(input.zoomFactor) && input.zoomFactor > 0
      ? input.zoomFactor
      : 1;

  let desiredX: number;
  let desiredY: number;
  if (input.anchor !== undefined) {
    const anchorRight = input.mainWindowBounds.x + (input.anchor.x + input.anchor.width) * scale;
    const anchorBottom = input.mainWindowBounds.y + (input.anchor.y + input.anchor.height) * scale;
    desiredX = anchorRight - width;
    desiredY = anchorBottom + 4;
  } else {
    desiredX = input.mainWindowBounds.x + input.mainWindowBounds.width - width - 16;
    desiredY = input.mainWindowBounds.y + 84;
  }

  const maxX = Math.max(input.workArea.x, input.workArea.x + input.workArea.width - width);
  const maxY = Math.max(input.workArea.y, input.workArea.y + input.workArea.height - height);
  return {
    x: clamp(desiredX, input.workArea.x, maxX),
    y: clamp(desiredY, input.workArea.y, maxY),
    width,
    height,
  };
}

function matchUrlPattern(url: string, pattern: string): boolean {
  if (pattern === "<all_urls>") {
    return /^(?:https?|file|ftp|chrome-extension):\/\//i.test(url);
  }
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\*/g, ".*")
    .replace(/\*/g, ".*");
  try {
    return new RegExp(`^${escaped}$`, "i").test(url);
  } catch {
    return false;
  }
}

function matchesContextMenuContexts(
  contexts: ReadonlyArray<string>,
  params: Pick<ContextMenuParams, "selectionText" | "linkURL" | "isEditable" | "mediaType">,
): boolean {
  const effective = contexts.length === 0 ? ["page"] : contexts;
  if (effective.includes("all")) return true;
  if (params.isEditable && effective.includes("editable")) return true;
  if (params.selectionText.trim().length > 0 && effective.includes("selection")) return true;
  if (params.linkURL.trim().length > 0 && effective.includes("link")) return true;
  if (params.mediaType === "image" && effective.includes("image")) return true;
  if (params.mediaType === "video" && effective.includes("video")) return true;
  if (params.mediaType === "audio" && effective.includes("audio")) return true;
  return effective.includes("page");
}

function formatChromeTab(snapshot: PreviewManager.PreviewSessionTabSnapshot) {
  return {
    id: snapshot.webContentsId,
    index: snapshot.index,
    windowId: EXTENSION_WINDOW_ID,
    active: snapshot.active,
    highlighted: snapshot.active,
    selected: snapshot.active,
    pinned: false,
    audible: snapshot.audible,
    discarded: false,
    autoDiscardable: false,
    mutedInfo: { muted: snapshot.audioMuted },
    url: snapshot.url,
    title: snapshot.title,
    ...(snapshot.favIconUrl === undefined ? {} : { favIconUrl: snapshot.favIconUrl }),
    status: snapshot.status,
    incognito: false,
  };
}

const formatBadgeColor = (raw: unknown): string | undefined => {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 && trimmed.length <= 32 ? trimmed : undefined;
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    const [r, g, b, a = 255] = raw.map((n) => (typeof n === "number" ? clamp(n, 0, 255) : 0));
    const alpha = Math.round((a / 255) * 1000) / 1000;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return undefined;
};

const detectRasterMime = (bytes: Uint8Array): string | null => {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  return null;
};

const readExtensionIconDataUrl = (installDir: string, relativePath: string): string | undefined => {
  const safe = normalizeExtensionRelativePath(relativePath);
  if (safe === null) return undefined;
  const root = NodePath.resolve(installDir);
  const resolved = NodePath.resolve(root, safe);
  if (resolved !== root && !resolved.startsWith(`${root}${NodePath.sep}`)) return undefined;
  try {
    const stat = NodeFS.lstatSync(resolved);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size <= 0 ||
      stat.size > BROWSER_EXTENSION_MAX_ICON_BYTES
    ) {
      return undefined;
    }
    const bytes = NodeFS.readFileSync(resolved);
    const mime = detectRasterMime(bytes);
    if (mime === null) return undefined;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
};

const bitmapToIconDataUrl = (bitmap: ExtensionImageBitmapPayload): string | undefined => {
  if (
    !Number.isInteger(bitmap.width) ||
    !Number.isInteger(bitmap.height) ||
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    bitmap.width > 256 ||
    bitmap.height > 256
  ) {
    return undefined;
  }
  const expected = bitmap.width * bitmap.height * 4;
  if (!(bitmap.rgba instanceof Uint8Array) || bitmap.rgba.byteLength !== expected) {
    return undefined;
  }
  // Chromium nativeImage.createFromBitmap expects BGRA on little-endian hosts.
  const bgra = Buffer.allocUnsafe(expected);
  for (let i = 0; i < expected; i += 4) {
    bgra[i] = bitmap.rgba[i + 2]!;
    bgra[i + 1] = bitmap.rgba[i + 1]!;
    bgra[i + 2] = bitmap.rgba[i]!;
    bgra[i + 3] = bitmap.rgba[i + 3]!;
  }
  try {
    const png = nativeImage
      .createFromBitmap(bgra, { width: bitmap.width, height: bitmap.height })
      .toPNG();
    if (png.byteLength === 0 || png.byteLength > BROWSER_EXTENSION_MAX_ICON_BYTES) {
      return undefined;
    }
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return undefined;
  }
};

interface ActionOverride {
  title?: string;
  badgeText?: string;
  badgeBackgroundColor?: string;
  badgeTextColor?: string;
  iconDataUrl?: string;
  popupPath?: string | null;
  enabled?: boolean;
}

interface ContextMenuEntry {
  readonly id: string;
  readonly extensionId: BrowserExtensionId;
  title: string;
  type: "normal" | "checkbox" | "radio" | "separator";
  contexts: ReadonlyArray<string>;
  documentUrlPatterns?: ReadonlyArray<string>;
  parentId?: string;
  enabled: boolean;
  visible: boolean;
  checked?: boolean;
}

interface LoadedHostExtension {
  readonly extensionId: BrowserExtensionId;
  readonly electronId: string;
  readonly installDir: string;
  readonly installed: InstalledBrowserExtension;
  readonly defaultAction: ActionOverride;
  readonly tabActionOverrides: Map<number, ActionOverride>;
  readonly contextMenus: Map<string, ContextMenuEntry>;
}

interface SessionHostState {
  readonly environmentId: string;
  readonly profileId: string;
  readonly bindingKey: string;
  readonly session: Session;
  suspended: boolean;
  nativeMessagingEnabled: boolean;
  readonly extensionsById: Map<BrowserExtensionId, LoadedHostExtension>;
  readonly extensionIdByElectronId: Map<string, BrowserExtensionId>;
  readonly boundServiceWorkerIds: Set<number>;
  readonly extensionFrames: Set<WebContents>;
  checkNativeMessagingGate?: () => Effect.Effect<void, BrowserExtensionError>;
}

interface ActivePopupState {
  readonly popupId: string;
  readonly bindingKey: string;
  readonly environmentId: string;
  readonly profileId: string;
  readonly extensionId: BrowserExtensionId;
  readonly electronId: string;
  readonly targetTabId: string;
  readonly window: BrowserWindow;
  readonly anchor?: BrowserExtensionPopupAnchor;
}

interface CallerContext {
  readonly sessionState: SessionHostState;
  readonly extension: LoadedHostExtension;
  readonly kind: "service-worker" | "frame";
  readonly serviceWorker?: ServiceWorkerMain;
  readonly webContents?: WebContents;
}

export interface SyncLoadedExtensionsInput {
  readonly environmentId: string;
  readonly profileId: string;
  readonly bindingKey: string;
  readonly session: Session;
  readonly suspended: boolean;
  readonly nativeMessagingEnabled: boolean;
  readonly installed: ReadonlyArray<InstalledBrowserExtension>;
  readonly loaded: ReadonlyArray<{
    readonly extensionId: BrowserExtensionId;
    readonly electronId: string;
    readonly directory: string;
  }>;
  readonly checkNativeMessagingGate?: () => Effect.Effect<void, BrowserExtensionError>;
}

export class DesktopExtensionHost extends Context.Service<
  DesktopExtensionHost,
  {
    readonly attachSession: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly bindingKey: string;
      readonly session: Session;
    }) => Effect.Effect<void>;
    readonly syncLoadedExtensions: (input: SyncLoadedExtensionsInput) => Effect.Effect<void>;
    readonly updateProfileFlags: (input: {
      readonly bindingKey: string;
      readonly suspended: boolean;
      readonly nativeMessagingEnabled: boolean;
    }) => Effect.Effect<void>;
    readonly listActions: (input: {
      readonly bindingKey: string;
      readonly tabId?: string;
      readonly installed: ReadonlyArray<InstalledBrowserExtension>;
      readonly suspended: boolean;
      readonly nativeMessagingEnabled: boolean;
    }) => Effect.Effect<{
      readonly suspended: boolean;
      readonly nativeMessagingEnabled: boolean;
      readonly actions: ReadonlyArray<BrowserExtensionRuntimeAction>;
    }>;
    readonly triggerAction: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly bindingKey: string;
      readonly tabId: string;
      readonly extensionId: BrowserExtensionId;
      readonly anchor?: BrowserExtensionPopupAnchor;
    }) => Effect.Effect<BrowserExtensionTriggerActionResult, BrowserExtensionError>;
    readonly closePopup: (popupId?: string) => Effect.Effect<void>;
    readonly openOptions: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly bindingKey: string;
      readonly tabId: string;
      readonly extensionId: BrowserExtensionId;
    }) => Effect.Effect<void, BrowserExtensionError>;
    readonly getContextMenuItemsForContents: (
      contents: WebContents,
      params: ContextMenuParams,
    ) => ReadonlyArray<MenuItemConstructorOptions>;
    readonly subscribeStateChanges: (
      listener: (event: DesktopPreviewExtensionStateChangeEvent) => Effect.Effect<void>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly shutdown: Effect.Effect<void>;
  }
>()("@cocode/desktop/preview/DesktopExtensionHost") {}

export interface DesktopExtensionHostOptions {
  readonly registerGlobalIpc?: boolean;
}

export const make = Effect.fn("DesktopExtensionHost.make")(function* (
  options: DesktopExtensionHostOptions = {},
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const previewManager = yield* PreviewManager.PreviewManager;
  const nativeMessaging = yield* DesktopNativeMessaging.DesktopNativeMessaging;
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const stateListenersRef = yield* Ref.make<
    ReadonlySet<(event: DesktopPreviewExtensionStateChangeEvent) => Effect.Effect<void>>
  >(new Set());

  const sessionsBySession = new WeakMap<Session, SessionHostState>();
  const sessionsByBinding = new Map<string, SessionHostState>();
  const attachedSessions = new WeakSet<Session>();
  const activeNotifications = new Map<
    string,
    { readonly title: string; readonly message: string }
  >();
  interface NativePortOwnerIdentity {
    readonly bindingKey: string;
    readonly electronId: string;
    readonly sender: ServiceWorkerMain | WebContents;
    readonly serviceWorkerVersionId?: number;
  }
  interface PendingNativeConnect extends NativePortOwnerIdentity {
    readonly endTask?: () => void;
    cancelled: boolean;
  }
  const portOwners = new Map<string, NativePortOwnerIdentity & { readonly endTask?: () => void }>();
  const pendingNativeConnects = new Set<PendingNativeConnect>();

  const releasePortOwner = (portId: string, disconnectNative: boolean): void => {
    const owner = portOwners.get(portId);
    if (owner === undefined) return;
    portOwners.delete(portId);
    try {
      owner.endTask?.();
    } catch {
      // Ignore already-ended worker task.
    }
    if (disconnectNative) {
      void runPromise(nativeMessaging.disconnectPort(portId).pipe(Effect.ignore));
    }
  };

  const releasePortsMatching = (
    predicate: (owner: NativePortOwnerIdentity) => boolean,
    disconnectNative: boolean,
  ): void => {
    for (const pending of Array.from(pendingNativeConnects)) {
      if (!predicate(pending)) continue;
      pending.cancelled = true;
      pendingNativeConnects.delete(pending);
      try {
        pending.endTask?.();
      } catch {
        // Ignore already-ended worker task.
      }
    }
    for (const [portId, owner] of Array.from(portOwners.entries())) {
      if (predicate(owner)) {
        releasePortOwner(portId, disconnectNative);
      }
    }
  };
  let activePopup: ActivePopupState | null = null;

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;

  const buildRuntimeAction = (
    ext: InstalledBrowserExtension,
    loaded: LoadedHostExtension | undefined,
    suspended: boolean,
    webContentsId?: number,
  ): BrowserExtensionRuntimeAction => {
    const base = loaded?.defaultAction;
    const tabOverride =
      webContentsId !== undefined ? loaded?.tabActionOverrides.get(webContentsId) : undefined;
    const title = tabOverride?.title ?? base?.title ?? ext.action?.defaultTitle ?? ext.name;
    const badgeText = (tabOverride?.badgeText ?? base?.badgeText ?? "").slice(
      0,
      MAX_BADGE_TEXT_LENGTH,
    );
    const badgeBackgroundColor = tabOverride?.badgeBackgroundColor ?? base?.badgeBackgroundColor;
    const badgeTextColor = tabOverride?.badgeTextColor ?? base?.badgeTextColor;
    const iconDataUrl =
      tabOverride?.iconDataUrl ??
      base?.iconDataUrl ??
      ext.action?.defaultIconDataUrl ??
      ext.iconDataUrl;
    const popupPath =
      tabOverride?.popupPath !== undefined
        ? tabOverride.popupPath
        : base?.popupPath !== undefined
          ? base.popupPath
          : (ext.action?.defaultPopupPath ?? null);
    const enabledOverride = tabOverride?.enabled ?? base?.enabled ?? true;
    const enabled = !suspended && ext.enabled && ext.loadError === undefined && enabledOverride;
    return {
      extensionId: ext.extensionId,
      title,
      badgeText,
      ...(badgeBackgroundColor === undefined ? {} : { badgeBackgroundColor }),
      ...(badgeTextColor === undefined ? {} : { badgeTextColor }),
      ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
      enabled,
      hasPopup: popupPath !== null && popupPath.length > 0,
    };
  };

  const emitStateChange = (sessionState: SessionHostState) => {
    const actions: Array<BrowserExtensionRuntimeAction> = [];
    for (const loaded of sessionState.extensionsById.values()) {
      if (!loaded.installed.enabled) continue;
      actions.push(buildRuntimeAction(loaded.installed, loaded, sessionState.suspended));
    }
    const event: DesktopPreviewExtensionStateChangeEvent = {
      environmentId: EnvironmentId.make(sessionState.environmentId),
      profileId: sessionState.profileId,
      suspended: sessionState.suspended,
      nativeMessagingEnabled: sessionState.nativeMessagingEnabled,
      activePopupId:
        activePopup !== null && activePopup.bindingKey === sessionState.bindingKey
          ? activePopup.popupId
          : null,
      actions,
    };
    const listeners = runSync(Ref.get(stateListenersRef));
    for (const listener of listeners) {
      void runPromise(listener(event).pipe(Effect.ignore));
    }
  };

  const closeActivePopup = (popupId?: string) => {
    const current = activePopup;
    if (current === null) return;
    if (popupId !== undefined && current.popupId !== popupId) return;
    activePopup = null;
    try {
      if (!current.window.isDestroyed()) {
        current.window.close();
      }
    } catch {
      // Ignore already-destroyed popup window.
    }
    const state = sessionsByBinding.get(current.bindingKey);
    if (state !== undefined) emitStateChange(state);
  };

  const sendNativeEventToSender = (
    sender: ServiceWorkerMain | WebContents,
    message: ExtensionNativeEventMessage,
  ) => {
    try {
      if ("isDestroyed" in sender && sender.isDestroyed()) return;
      sender.send(EXTENSION_NATIVE_EVENT_CHANNEL, message);
    } catch {
      // Ignore closed target.
    }
  };

  const sendEventToExtension = async (
    sessionState: SessionHostState,
    extension: LoadedHostExtension,
    message: ExtensionEventMessage,
    wakeServiceWorker: boolean,
  ): Promise<void> => {
    const scopeUrl = `chrome-extension://${extension.electronId}/`;
    const serviceWorkers = sessionState.session.serviceWorkers;
    if (serviceWorkers) {
      let sentToWorker = false;
      if (wakeServiceWorker) {
        try {
          const sw = await serviceWorkers.startWorkerForScope(scopeUrl);
          bindServiceWorker(sessionState, sw);
          if (!sw.isDestroyed()) {
            sw.send(EXTENSION_EVENT_CHANNEL, message);
            sentToWorker = true;
          }
        } catch {
          // Electron can reject startWorkerForScope while the worker is already starting or running.
        }
      }
      if (!sentToWorker) {
        const running = serviceWorkers.getAllRunning();
        for (const [versionIdStr, info] of Object.entries(running)) {
          if (info.scope !== scopeUrl) continue;
          const sw = serviceWorkers.getWorkerFromVersionID(Number(versionIdStr));
          if (sw && !sw.isDestroyed()) {
            bindServiceWorker(sessionState, sw);
            sw.send(EXTENSION_EVENT_CHANNEL, message);
          }
        }
      }
    }
    for (const wc of Array.from(sessionState.extensionFrames)) {
      if (wc.isDestroyed()) {
        sessionState.extensionFrames.delete(wc);
        continue;
      }
      if (parseExtensionOriginId(wc.getURL()) === extension.electronId) {
        wc.send(EXTENSION_EVENT_CHANNEL, message);
      }
    }
  };

  const broadcastSessionEvent = (session: Session, message: ExtensionEventMessage): void => {
    const sessionState = sessionsBySession.get(session);
    if (sessionState === undefined || sessionState.suspended) return;
    for (const ext of sessionState.extensionsById.values()) {
      void sendEventToExtension(sessionState, ext, message, false);
    }
  };

  const handleExtensionCall = async (
    caller: CallerContext,
    request: ExtensionCallRequest,
  ): Promise<ExtensionCallResponse> => {
    const { sessionState, extension } = caller;
    if (sessionState.suspended) {
      return { ok: false, error: "Extensions are currently stopped for this profile." };
    }
    const { api, method, args } = request;

    try {
      if (api === "action") {
        const details = isRecord(args[0]) ? args[0] : {};
        const tabId = typeof details["tabId"] === "number" ? details["tabId"] : undefined;
        const getBucket = (): ActionOverride => {
          if (tabId === undefined) return extension.defaultAction;
          let existing = extension.tabActionOverrides.get(tabId);
          if (existing === undefined) {
            existing = {};
            extension.tabActionOverrides.set(tabId, existing);
          }
          return existing;
        };
        const readBucket = (): ActionOverride =>
          tabId !== undefined
            ? { ...extension.defaultAction, ...extension.tabActionOverrides.get(tabId) }
            : extension.defaultAction;

        switch (method) {
          case "setBadgeText": {
            const text = typeof details["text"] === "string" ? details["text"] : "";
            getBucket().badgeText = text.slice(0, MAX_BADGE_TEXT_LENGTH);
            emitStateChange(sessionState);
            return { ok: true, value: undefined };
          }
          case "getBadgeText":
            return { ok: true, value: readBucket().badgeText ?? "" };
          case "setBadgeBackgroundColor": {
            const color = formatBadgeColor(details["color"]);
            if (color !== undefined) {
              getBucket().badgeBackgroundColor = color;
              emitStateChange(sessionState);
            }
            return { ok: true, value: undefined };
          }
          case "getBadgeBackgroundColor":
            return { ok: true, value: readBucket().badgeBackgroundColor ?? "#000000" };
          case "setBadgeTextColor": {
            const color = formatBadgeColor(details["color"]);
            if (color !== undefined) {
              getBucket().badgeTextColor = color;
              emitStateChange(sessionState);
            }
            return { ok: true, value: undefined };
          }
          case "getBadgeTextColor":
            return { ok: true, value: readBucket().badgeTextColor ?? "#ffffff" };
          case "setTitle": {
            if (typeof details["title"] === "string") {
              getBucket().title = details["title"];
              emitStateChange(sessionState);
            }
            return { ok: true, value: undefined };
          }
          case "getTitle":
            return {
              ok: true,
              value:
                readBucket().title ??
                extension.installed.action?.defaultTitle ??
                extension.installed.name,
            };
          case "setPopup": {
            const popup = typeof details["popup"] === "string" ? details["popup"].trim() : "";
            if (popup.length === 0) {
              getBucket().popupPath = null;
            } else {
              const safe = normalizeExtensionRelativePath(popup, { allowSuffix: true });
              if (safe === null) {
                return { ok: false, error: `Invalid action popup path "${popup}".` };
              }
              getBucket().popupPath = safe;
            }
            emitStateChange(sessionState);
            return { ok: true, value: undefined };
          }
          case "getPopup": {
            const bucket = readBucket();
            const path =
              bucket.popupPath !== undefined
                ? bucket.popupPath
                : (extension.installed.action?.defaultPopupPath ?? null);
            return {
              ok: true,
              value: path ? `chrome-extension://${extension.electronId}/${path}` : "",
            };
          }
          case "getUserSettings":
            return { ok: true, value: { isOnToolbar: true } };
          case "setIcon": {
            let iconDataUrl: string | undefined;
            const rawBitmap = details["bitmap"];
            if (isRecord(rawBitmap) && rawBitmap["rgba"] instanceof Uint8Array) {
              iconDataUrl = bitmapToIconDataUrl(
                rawBitmap as unknown as ExtensionImageBitmapPayload,
              );
            }
            if (iconDataUrl === undefined) {
              const rawPath = details["path"];
              if (typeof rawPath === "string") {
                iconDataUrl = readExtensionIconDataUrl(extension.installDir, rawPath);
              } else if (isRecord(rawPath)) {
                const preferred = Object.entries(rawPath)
                  .map(([size, rel]) => ({ size: Number(size) || 0, rel }))
                  .filter(
                    (entry): entry is { size: number; rel: string } =>
                      typeof entry.rel === "string",
                  )
                  .toSorted((a, b) => b.size - a.size);
                for (const candidate of preferred) {
                  iconDataUrl = readExtensionIconDataUrl(extension.installDir, candidate.rel);
                  if (iconDataUrl !== undefined) break;
                }
              }
            }
            if (iconDataUrl !== undefined) {
              getBucket().iconDataUrl = iconDataUrl;
              emitStateChange(sessionState);
            }
            return { ok: true, value: undefined };
          }
          case "enable": {
            const targetTabId = typeof args[0] === "number" ? args[0] : tabId;
            if (targetTabId !== undefined) {
              const bucket = extension.tabActionOverrides.get(targetTabId) ?? {};
              bucket.enabled = true;
              extension.tabActionOverrides.set(targetTabId, bucket);
            } else {
              extension.defaultAction.enabled = true;
            }
            emitStateChange(sessionState);
            return { ok: true, value: undefined };
          }
          case "disable": {
            const targetTabId = typeof args[0] === "number" ? args[0] : tabId;
            if (targetTabId !== undefined) {
              const bucket = extension.tabActionOverrides.get(targetTabId) ?? {};
              bucket.enabled = false;
              extension.tabActionOverrides.set(targetTabId, bucket);
            } else {
              extension.defaultAction.enabled = false;
            }
            emitStateChange(sessionState);
            return { ok: true, value: undefined };
          }
          case "isEnabled":
            return { ok: true, value: readBucket().enabled ?? true };
          case "openPopup": {
            const tabs = await runPromise(previewManager.listSessionTabs(sessionState.session));
            const target = tabs.find((tab) => tab.active) ?? tabs[0];
            if (target === undefined) {
              return { ok: false, error: "No active preview tab available for popup." };
            }
            await runPromise(
              triggerAction({
                environmentId: sessionState.environmentId,
                profileId: sessionState.profileId,
                bindingKey: sessionState.bindingKey,
                tabId: target.tabId,
                extensionId: extension.extensionId,
              }),
            );
            return { ok: true, value: undefined };
          }
          default:
            return { ok: false, error: `Unsupported action.${method}` };
        }
      }

      if (api === "tabs") {
        const tabs = await runPromise(previewManager.listSessionTabs(sessionState.session));
        switch (method) {
          case "query": {
            const info = isRecord(args[0]) ? args[0] : {};
            const filtered = tabs.filter((tab) => {
              if (typeof info["active"] === "boolean" && tab.active !== info["active"]) {
                return false;
              }
              if (typeof info["windowId"] === "number") {
                const winId = info["windowId"];
                if (winId !== -2 && winId !== EXTENSION_WINDOW_ID) return false;
              }
              if (typeof info["status"] === "string" && tab.status !== info["status"]) {
                return false;
              }
              if (typeof info["audible"] === "boolean" && tab.audible !== info["audible"]) {
                return false;
              }
              if (typeof info["muted"] === "boolean" && tab.audioMuted !== info["muted"]) {
                return false;
              }
              if (typeof info["index"] === "number" && tab.index !== info["index"]) {
                return false;
              }
              if (typeof info["title"] === "string" && tab.title !== info["title"]) {
                return false;
              }
              const urlFilter = info["url"];
              if (typeof urlFilter === "string") {
                if (!matchUrlPattern(tab.url, urlFilter)) return false;
              } else if (Array.isArray(urlFilter)) {
                if (
                  !urlFilter.some((pat) => typeof pat === "string" && matchUrlPattern(tab.url, pat))
                ) {
                  return false;
                }
              }
              return true;
            });
            return { ok: true, value: filtered.map(formatChromeTab) };
          }
          case "get": {
            const tabWcId = args[0];
            if (typeof tabWcId !== "number") return { ok: false, error: "Invalid tabId." };
            const found = tabs.find((tab) => tab.webContentsId === tabWcId);
            if (found === undefined) return { ok: false, error: `No tab with id: ${tabWcId}.` };
            return { ok: true, value: formatChromeTab(found) };
          }
          case "getCurrent": {
            if (caller.kind !== "frame" || caller.webContents === undefined) {
              return { ok: true, value: undefined };
            }
            const found = tabs.find((tab) => tab.webContentsId === caller.webContents?.id);
            return { ok: true, value: found === undefined ? undefined : formatChromeTab(found) };
          }
          case "create": {
            const props = isRecord(args[0]) ? args[0] : {};
            const rawUrl = typeof props["url"] === "string" ? props["url"] : "about:blank";
            const validated = validateExtensionTargetUrl(rawUrl, extension.electronId);
            if (!validated.ok) return { ok: false, error: validated.error };
            const activeTab = tabs.find((tab) => tab.active) ?? tabs[0];
            const created = await runPromise(
              previewManager.openExtensionPage({
                ...(activeTab === undefined ? {} : { tabId: activeTab.tabId }),
                url: validated.url,
                background: props["active"] === false,
                session: sessionState.session,
                awaitCreatedTab: true,
              }),
            );
            if (created === undefined) {
              return { ok: false, error: "Could not create preview tab." };
            }
            const resolvedUrl =
              created.url && created.url !== "about:blank" ? created.url : validated.url;
            return {
              ok: true,
              value: formatChromeTab({
                ...created,
                url: resolvedUrl,
                active: props["active"] !== false,
              }),
            };
          }
          case "update": {
            const tabWcId = typeof args[0] === "number" ? args[0] : undefined;
            const props = isRecord(typeof args[0] === "number" ? args[1] : args[0])
              ? ((typeof args[0] === "number" ? args[1] : args[0]) as Record<string, unknown>)
              : {};
            const target =
              tabWcId !== undefined
                ? tabs.find((tab) => tab.webContentsId === tabWcId)
                : (tabs.find((tab) => tab.active) ?? tabs[0]);
            if (target === undefined) return { ok: false, error: "Tab not found." };
            if (typeof props["url"] === "string") {
              const validated = validateExtensionTargetUrl(props["url"], extension.electronId);
              if (!validated.ok) return { ok: false, error: validated.error };
              if (validated.url.startsWith("chrome-extension://")) {
                await runPromise(
                  previewManager
                    .navigateExtensionPage(target.tabId, validated.url)
                    .pipe(Effect.ignore),
                );
              } else {
                await runPromise(
                  previewManager.navigate(target.tabId, validated.url).pipe(Effect.ignore),
                );
              }
            }
            if (typeof props["muted"] === "boolean") {
              await runPromise(
                previewManager.setAudioMuted(target.tabId, props["muted"]).pipe(Effect.ignore),
              );
            }
            return { ok: true, value: formatChromeTab(target) };
          }
          case "remove": {
            const rawIds = args[0];
            const ids = Array.isArray(rawIds)
              ? rawIds.filter((id): id is number => typeof id === "number")
              : typeof rawIds === "number"
                ? [rawIds]
                : [];
            for (const wcId of ids) {
              const target = tabs.find((tab) => tab.webContentsId === wcId);
              if (target !== undefined) {
                const closed = await runPromise(
                  previewManager
                    .requestCloseTab(target.tabId)
                    .pipe(Effect.orElseSucceed(() => false)),
                );
                if (!closed) {
                  return { ok: false, error: `Could not close tab with id: ${wcId}.` };
                }
              }
            }
            return { ok: true, value: undefined };
          }
          case "reload": {
            const tabWcId = typeof args[0] === "number" ? args[0] : undefined;
            const target =
              tabWcId !== undefined
                ? tabs.find((tab) => tab.webContentsId === tabWcId)
                : (tabs.find((tab) => tab.active) ?? tabs[0]);
            if (target !== undefined) {
              await runPromise(previewManager.refresh(target.tabId).pipe(Effect.ignore));
            }
            return { ok: true, value: undefined };
          }
          case "captureVisibleTab": {
            const activeTab = tabs.find((tab) => tab.active) ?? tabs[0];
            if (activeTab === undefined) return { ok: false, error: "No visible tab to capture." };
            if (activeTab.controller === "agent") {
              return { ok: false, error: "Cannot capture a tab currently controlled by an agent." };
            }
            const image = await activeTab.webContents.capturePage();
            return { ok: true, value: image.toDataURL() };
          }
          default:
            return { ok: false, error: `Unsupported tabs.${method}` };
        }
      }

      if (api === "windows") {
        const tabs = await runPromise(previewManager.listSessionTabs(sessionState.session));
        const mainWin = Option.getOrUndefined(await runPromise(previewManager.getMainWindow));
        const bounds =
          mainWin && !mainWin.isDestroyed()
            ? mainWin.getBounds()
            : { x: 0, y: 0, width: 1280, height: 800 };
        const makeChromeWindow = (populate: boolean) => ({
          id: EXTENSION_WINDOW_ID,
          focused: mainWin && !mainWin.isDestroyed() ? mainWin.isFocused() : true,
          top: bounds.y,
          left: bounds.x,
          width: bounds.width,
          height: bounds.height,
          incognito: false,
          type: "normal",
          state:
            mainWin && !mainWin.isDestroyed() && mainWin.isMaximized() ? "maximized" : "normal",
          alwaysOnTop: false,
          ...(populate ? { tabs: tabs.map(formatChromeTab) } : {}),
        });
        const getInfo = isRecord(args[method === "get" ? 1 : 0])
          ? (args[method === "get" ? 1 : 0] as Record<string, unknown>)
          : {};
        const populate = getInfo["populate"] === true;

        switch (method) {
          case "get":
          case "getCurrent":
          case "getLastFocused":
            return { ok: true, value: makeChromeWindow(populate) };
          case "getAll":
            return { ok: true, value: [makeChromeWindow(populate)] };
          case "create": {
            const createData = isRecord(args[0]) ? args[0] : {};
            const urls = Array.isArray(createData["url"])
              ? createData["url"].filter((u): u is string => typeof u === "string")
              : typeof createData["url"] === "string"
                ? [createData["url"]]
                : [];
            const activeTab = tabs.find((tab) => tab.active) ?? tabs[0];
            for (const rawUrl of urls) {
              const validated = validateExtensionTargetUrl(rawUrl, extension.electronId);
              if (!validated.ok) return { ok: false, error: validated.error };
              await runPromise(
                previewManager.openExtensionPage({
                  ...(activeTab === undefined ? {} : { tabId: activeTab.tabId }),
                  url: validated.url,
                  background: createData["focused"] === false,
                }),
              );
            }
            return { ok: true, value: makeChromeWindow(true) };
          }
          case "update":
            if (
              isRecord(args[1]) &&
              args[1]["focused"] === true &&
              mainWin &&
              !mainWin.isDestroyed()
            ) {
              mainWin.focus();
            }
            return { ok: true, value: makeChromeWindow(false) };
          case "remove":
            if (activePopup !== null && activePopup.extensionId === extension.extensionId) {
              closeActivePopup(activePopup.popupId);
            }
            return { ok: true, value: undefined };
          default:
            return { ok: false, error: `Unsupported windows.${method}` };
        }
      }

      if (api === "contextMenus") {
        switch (method) {
          case "create": {
            const props = isRecord(args[0]) ? args[0] : {};
            const id = typeof props["id"] === "string" ? props["id"] : NodeCrypto.randomUUID();
            if (
              !extension.contextMenus.has(id) &&
              extension.contextMenus.size >= MAX_CONTEXT_MENUS_PER_EXTENSION
            ) {
              return {
                ok: false,
                error: "Maximum number of extension context menu items reached.",
              };
            }
            const rawType = props["type"];
            const type: ContextMenuEntry["type"] =
              rawType === "checkbox" || rawType === "radio" || rawType === "separator"
                ? rawType
                : "normal";
            const contexts = Array.isArray(props["contexts"])
              ? props["contexts"].filter((c): c is string => typeof c === "string")
              : ["page"];
            const documentUrlPatterns = Array.isArray(props["documentUrlPatterns"])
              ? props["documentUrlPatterns"].filter((p): p is string => typeof p === "string")
              : undefined;
            extension.contextMenus.set(id, {
              id,
              extensionId: extension.extensionId,
              title: typeof props["title"] === "string" ? props["title"] : extension.installed.name,
              type,
              contexts,
              ...(documentUrlPatterns === undefined ? {} : { documentUrlPatterns }),
              ...(typeof props["parentId"] === "string" ? { parentId: props["parentId"] } : {}),
              enabled: props["enabled"] !== false,
              visible: props["visible"] !== false,
              ...(typeof props["checked"] === "boolean" ? { checked: props["checked"] } : {}),
            });
            return { ok: true, value: id };
          }
          case "update": {
            const id = String(args[0] ?? "");
            const existing = extension.contextMenus.get(id);
            if (existing === undefined) {
              return { ok: false, error: `Cannot find menu item with id ${id}.` };
            }
            const props = isRecord(args[1]) ? args[1] : {};
            if (typeof props["title"] === "string") existing.title = props["title"];
            if (typeof props["enabled"] === "boolean") existing.enabled = props["enabled"];
            if (typeof props["visible"] === "boolean") existing.visible = props["visible"];
            if (typeof props["checked"] === "boolean") existing.checked = props["checked"];
            if (Array.isArray(props["contexts"])) {
              existing.contexts = props["contexts"].filter(
                (c): c is string => typeof c === "string",
              );
            }
            if (Array.isArray(props["documentUrlPatterns"])) {
              existing.documentUrlPatterns = props["documentUrlPatterns"].filter(
                (p): p is string => typeof p === "string",
              );
            }
            return { ok: true, value: undefined };
          }
          case "remove": {
            extension.contextMenus.delete(String(args[0] ?? ""));
            return { ok: true, value: undefined };
          }
          case "removeAll": {
            extension.contextMenus.clear();
            return { ok: true, value: undefined };
          }
          default:
            return { ok: false, error: `Unsupported contextMenus.${method}` };
        }
      }

      if (api === "webNavigation") {
        const tabs = await runPromise(previewManager.listSessionTabs(sessionState.session));
        const details = isRecord(args[0]) ? args[0] : {};
        const target = tabs.find((tab) => tab.webContentsId === details["tabId"]);
        const listTargetFrames = (snapshot: PreviewManager.PreviewSessionTabSnapshot) => {
          const mainFrame = snapshot.webContents.mainFrame;
          const frames = mainFrame?.framesInSubtree ?? [];
          if (frames.length === 0) {
            return [{ errorOccurred: false, url: snapshot.url, parentFrameId: -1, frameId: 0 }];
          }
          return frames.map((frame, index) => {
            const isMain = index === 0 || frame === mainFrame;
            const parent = frame.parent;
            const parentFrameId = isMain
              ? -1
              : parent == null || parent === mainFrame
                ? 0
                : parent.routingId;
            return {
              errorOccurred: false,
              url: frame.url,
              parentFrameId,
              frameId: isMain ? 0 : frame.routingId,
            };
          });
        };
        if (method === "getFrame") {
          if (target === undefined || typeof details["frameId"] !== "number") {
            return { ok: true, value: null };
          }
          const frame = listTargetFrames(target).find(
            (entry) => entry.frameId === details["frameId"],
          );
          return { ok: true, value: frame ?? null };
        }
        if (method === "getAllFrames") {
          if (target === undefined) return { ok: true, value: null };
          return { ok: true, value: listTargetFrames(target) };
        }
        return { ok: false, error: `Unsupported webNavigation.${method}` };
      }

      if (api === "commands" && method === "getAll") {
        const commands = (extension.installed.commands ?? []).map((cmd) => ({
          name: cmd.name,
          description: cmd.description ?? "",
          shortcut: cmd.suggestedKey ?? "",
        }));
        return { ok: true, value: commands };
      }

      if (api === "notifications") {
        switch (method) {
          case "create": {
            const firstArg = args[0];
            const hasExplicitId = typeof firstArg === "string";
            const id: string =
              hasExplicitId && firstArg.length > 0 ? firstArg : NodeCrypto.randomUUID();
            const opts = isRecord(hasExplicitId ? args[1] : args[0])
              ? ((hasExplicitId ? args[1] : args[0]) as Record<string, unknown>)
              : {};
            const title =
              typeof opts["title"] === "string" ? opts["title"] : extension.installed.name;
            const body = typeof opts["message"] === "string" ? opts["message"] : "";
            activeNotifications.set(id, { title, message: body });
            try {
              if (Notification.isSupported()) {
                const notif = new Notification({ title, body });
                notif.on("click", () => {
                  void sendEventToExtension(
                    sessionState,
                    extension,
                    { api: "notifications", event: "onClicked", args: [id] },
                    true,
                  );
                });
                notif.on("close", () => {
                  activeNotifications.delete(id);
                  void sendEventToExtension(
                    sessionState,
                    extension,
                    { api: "notifications", event: "onClosed", args: [id, false] },
                    false,
                  );
                });
                notif.show();
              }
            } catch {
              // Headless / CI environments may not support OS notifications.
            }
            return { ok: true, value: id };
          }
          case "update": {
            const id = String(args[0] ?? "");
            const existing = activeNotifications.get(id);
            if (existing === undefined) return { ok: true, value: false };
            const opts = isRecord(args[1]) ? args[1] : {};
            activeNotifications.set(id, {
              title: typeof opts["title"] === "string" ? opts["title"] : existing.title,
              message: typeof opts["message"] === "string" ? opts["message"] : existing.message,
            });
            return { ok: true, value: true };
          }
          case "clear": {
            const id = String(args[0] ?? "");
            return { ok: true, value: activeNotifications.delete(id) };
          }
          case "getAll": {
            const all: Record<string, boolean> = {};
            for (const id of activeNotifications.keys()) all[id] = true;
            return { ok: true, value: all };
          }
          default:
            return { ok: false, error: `Unsupported notifications.${method}` };
        }
      }

      if (api === "permissions") {
        if (method === "getAll") {
          return {
            ok: true,
            value: {
              permissions: [...extension.installed.permissions],
              origins: [...extension.installed.hostPermissions],
            },
          };
        }
        if (method === "contains") {
          const query = isRecord(args[0]) ? args[0] : {};
          return {
            ok: true,
            value: extensionHasPermissions(extension.installed, query),
          };
        }
        return { ok: false, error: `Unsupported permissions.${method}` };
      }

      if (api === "runtime") {
        if (method === "getPlatformInfo") {
          return {
            ok: true,
            value: {
              os:
                environment.platform === "darwin"
                  ? "mac"
                  : environment.platform === "win32"
                    ? "win"
                    : "linux",
              arch: environment.processArch === "arm64" ? "arm64" : "x86-64",
              nacl_arch: environment.processArch === "arm64" ? "arm64" : "x86-64",
            },
          };
        }
        if (method === "openOptionsPage") {
          const tabs = await runPromise(previewManager.listSessionTabs(sessionState.session));
          const target = tabs.find((tab) => tab.active) ?? tabs[0];
          await runPromise(
            openOptions({
              environmentId: sessionState.environmentId,
              profileId: sessionState.profileId,
              bindingKey: sessionState.bindingKey,
              tabId: target?.tabId ?? "",
              extensionId: extension.extensionId,
            }),
          );
          return { ok: true, value: undefined };
        }
        if (method === "sendNativeMessage") {
          const hostName = typeof args[0] === "string" ? args[0] : "";
          const gateError = await checkNativeMessagingAccess(sessionState, extension);
          if (gateError !== null) return { ok: false, error: gateError };
          const task = caller.serviceWorker?.startTask();
          try {
            const response = await runPromise(
              nativeMessaging.sendOneShot({
                bindingKey: sessionState.bindingKey,
                extensionId: extension.electronId,
                hostName,
                message: args[1],
              }),
            );
            return { ok: true, value: response };
          } finally {
            task?.end();
          }
        }
      }

      return { ok: false, error: `Unsupported extension API call: ${api}.${method}` };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const checkNativeMessagingAccess = async (
    sessionState: SessionHostState,
    extension: LoadedHostExtension,
  ): Promise<string | null> => {
    if (sessionState.suspended) {
      return "Extensions are stopped for this profile.";
    }
    if (!extension.installed.requestsNativeMessaging) {
      return "This extension does not declare the nativeMessaging permission.";
    }
    if (!sessionState.nativeMessagingEnabled) {
      return "Native messaging is disabled for this browser profile. Enable it in Settings > Browser Extensions.";
    }
    if (sessionState.checkNativeMessagingGate !== undefined) {
      const gateResult = await runPromise(Effect.result(sessionState.checkNativeMessagingGate()));
      if (gateResult._tag === "Failure") {
        return gateResult.failure.detail;
      }
      if (sessionState.suspended) {
        return "Extensions are stopped for this profile.";
      }
      if (!sessionState.nativeMessagingEnabled) {
        return "Native messaging is disabled for this browser profile. Enable it in Settings > Browser Extensions.";
      }
    }
    return null;
  };

  const handleNativeConnect = async (
    caller: CallerContext,
    hostName: unknown,
  ): Promise<
    { readonly ok: true; readonly portId: string } | { readonly ok: false; readonly error: string }
  > => {
    if (typeof hostName !== "string") {
      return { ok: false, error: "Native messaging host name must be a string." };
    }
    const gateError = await checkNativeMessagingAccess(caller.sessionState, caller.extension);
    if (gateError !== null) {
      return { ok: false, error: gateError };
    }
    const sender = caller.serviceWorker ?? caller.webContents;
    if (sender === undefined) {
      return { ok: false, error: "Caller context is unavailable." };
    }
    let endTask: (() => void) | undefined;
    const swVersionId = caller.serviceWorker?.versionId;
    if (
      caller.kind === "service-worker" &&
      caller.serviceWorker !== undefined &&
      typeof caller.serviceWorker.startTask === "function"
    ) {
      try {
        const task = caller.serviceWorker.startTask();
        endTask = () => task.end();
      } catch {
        // Worker may already be terminating; continue without task handle.
      }
    }
    const pending: PendingNativeConnect = {
      bindingKey: caller.sessionState.bindingKey,
      electronId: caller.extension.electronId,
      sender,
      ...(swVersionId === undefined ? {} : { serviceWorkerVersionId: swVersionId }),
      ...(endTask === undefined ? {} : { endTask }),
      cancelled: false,
    };
    pendingNativeConnects.add(pending);
    const connected = await runPromise(
      Effect.result(
        nativeMessaging.connectPort({
          bindingKey: caller.sessionState.bindingKey,
          extensionId: caller.extension.electronId,
          hostName,
          onMessage: (payload, portId) => {
            if (pending.cancelled) return;
            sendNativeEventToSender(sender, {
              portId,
              kind: "message",
              payload,
            });
          },
          onDisconnect: (error, portId) => {
            releasePortOwner(portId, false);
            if (pending.cancelled) return;
            sendNativeEventToSender(sender, {
              portId,
              kind: "disconnect",
              ...(error === undefined ? {} : { error }),
            });
          },
        }),
      ),
    );
    pendingNativeConnects.delete(pending);
    if (connected._tag === "Failure") {
      if (!pending.cancelled) {
        try {
          endTask?.();
        } catch {
          // Ignore already-ended worker task.
        }
      }
      return { ok: false, error: connected.failure.detail };
    }
    const createdPortId = connected.success.portId;
    if (
      pending.cancelled ||
      !caller.sessionState.nativeMessagingEnabled ||
      caller.sessionState.suspended
    ) {
      if (!pending.cancelled) {
        try {
          endTask?.();
        } catch {
          // Ignore already-ended worker task.
        }
      }
      void runPromise(nativeMessaging.disconnectPort(createdPortId).pipe(Effect.ignore));
      return { ok: false, error: "Native messaging connection was cancelled." };
    }
    portOwners.set(createdPortId, {
      bindingKey: caller.sessionState.bindingKey,
      electronId: caller.extension.electronId,
      sender,
      ...(swVersionId === undefined ? {} : { serviceWorkerVersionId: swVersionId }),
      ...(endTask === undefined ? {} : { endTask }),
    });
    return { ok: true, portId: createdPortId };
  };

  const handleNativePost = async (
    caller: CallerContext,
    payload: unknown,
  ): Promise<ExtensionCallResponse> => {
    if (!isRecord(payload) || typeof payload["portId"] !== "string") {
      return { ok: false, error: "Invalid native messaging post request." };
    }
    const portId = payload["portId"];
    const owner = portOwners.get(portId);
    const sender = caller.serviceWorker ?? caller.webContents;
    if (owner === undefined || owner.sender !== sender) {
      return { ok: false, error: "Native messaging port does not belong to this caller." };
    }
    const result = await runPromise(
      Effect.result(nativeMessaging.postMessage(portId, payload["message"])),
    );
    if (result._tag === "Failure") {
      return { ok: false, error: result.failure.detail };
    }
    return { ok: true, value: undefined };
  };

  const handleNativeDisconnect = (caller: CallerContext, portId: unknown): void => {
    if (typeof portId !== "string") return;
    const owner = portOwners.get(portId);
    const sender = caller.serviceWorker ?? caller.webContents;
    if (owner === undefined || owner.sender !== sender) return;
    releasePortOwner(portId, true);
  };

  const resolveServiceWorkerCaller = (
    sessionState: SessionHostState,
    sw: ServiceWorkerMain,
  ): CallerContext | null => {
    const electronId = parseExtensionOriginId(sw.scope);
    if (electronId === null) return null;
    const extensionId = sessionState.extensionIdByElectronId.get(electronId);
    if (extensionId === undefined) return null;
    const extension = sessionState.extensionsById.get(extensionId);
    if (extension === undefined) return null;
    return {
      sessionState,
      extension,
      kind: "service-worker",
      serviceWorker: sw,
    };
  };

  const bindServiceWorker = (sessionState: SessionHostState, sw: ServiceWorkerMain | undefined) => {
    if (sw === undefined || sw.isDestroyed()) return;
    if (parseExtensionOriginId(sw.scope) === null) return;
    if (sessionState.boundServiceWorkerIds.has(sw.versionId)) return;
    sessionState.boundServiceWorkerIds.add(sw.versionId);

    sw.ipc.handle(EXTENSION_CALL_CHANNEL, (_event, request: ExtensionCallRequest) => {
      const caller = resolveServiceWorkerCaller(sessionState, sw);
      if (caller === null) {
        return { ok: false, error: "Extension is not registered in this profile." };
      }
      return handleExtensionCall(caller, request);
    });
    sw.ipc.handle(EXTENSION_NATIVE_CONNECT_CHANNEL, (_event, hostName: unknown) => {
      const caller = resolveServiceWorkerCaller(sessionState, sw);
      if (caller === null) {
        return { ok: false, error: "Extension is not registered in this profile." };
      }
      return handleNativeConnect(caller, hostName);
    });
    sw.ipc.handle(EXTENSION_NATIVE_POST_CHANNEL, (_event, payload: unknown) => {
      const caller = resolveServiceWorkerCaller(sessionState, sw);
      if (caller === null) {
        return { ok: false, error: "Extension is not registered in this profile." };
      }
      return handleNativePost(caller, payload);
    });
    sw.ipc.on(EXTENSION_NATIVE_DISCONNECT_CHANNEL, (_event, portId: unknown) => {
      const caller = resolveServiceWorkerCaller(sessionState, sw);
      if (caller !== null) handleNativeDisconnect(caller, portId);
    });
  };

  const resolveFrameCaller = (
    sender: WebContents,
    senderFrameUrl: string | undefined,
  ): CallerContext | null => {
    const sessionState = sessionsBySession.get(sender.session);
    if (sessionState === undefined) return null;
    const url = senderFrameUrl ?? sender.getURL();
    const electronId = parseExtensionOriginId(url);
    if (electronId === null) return null;
    const extensionId = sessionState.extensionIdByElectronId.get(electronId);
    if (extensionId === undefined) return null;
    const extension = sessionState.extensionsById.get(extensionId);
    if (extension === undefined) return null;
    if (!sessionState.extensionFrames.has(sender)) {
      sessionState.extensionFrames.add(sender);
      sender.once("destroyed", () => {
        sessionState.extensionFrames.delete(sender);
        releasePortsMatching((owner) => owner.sender === sender, true);
      });
    }
    return {
      sessionState,
      extension,
      kind: "frame",
      webContents: sender,
    };
  };

  const shouldRegisterGlobalIpc =
    options.registerGlobalIpc ??
    (typeof ipcMain?.handle === "function" && typeof ipcMain?.on === "function");
  if (shouldRegisterGlobalIpc) {
    ipcMain.removeHandler(EXTENSION_CALL_CHANNEL);
    ipcMain.removeHandler(EXTENSION_NATIVE_CONNECT_CHANNEL);
    ipcMain.removeHandler(EXTENSION_NATIVE_POST_CHANNEL);
    ipcMain.handle(EXTENSION_CALL_CHANNEL, (event, request: ExtensionCallRequest) => {
      const caller = resolveFrameCaller(event.sender, event.senderFrame?.url);
      if (caller === null) {
        return { ok: false, error: "Unauthorized extension API caller." };
      }
      return handleExtensionCall(caller, request);
    });
    ipcMain.handle(EXTENSION_NATIVE_CONNECT_CHANNEL, (event, hostName: unknown) => {
      const caller = resolveFrameCaller(event.sender, event.senderFrame?.url);
      if (caller === null) {
        return { ok: false, error: "Unauthorized native messaging caller." };
      }
      return handleNativeConnect(caller, hostName);
    });
    ipcMain.handle(EXTENSION_NATIVE_POST_CHANNEL, (event, payload: unknown) => {
      const caller = resolveFrameCaller(event.sender, event.senderFrame?.url);
      if (caller === null) {
        return { ok: false, error: "Unauthorized native messaging caller." };
      }
      return handleNativePost(caller, payload);
    });
    const onNativeDisconnect = (event: Electron.IpcMainEvent, portId: unknown) => {
      const caller = resolveFrameCaller(event.sender, event.senderFrame?.url);
      if (caller !== null) handleNativeDisconnect(caller, portId);
    };
    const onPopupResize = (event: Electron.IpcMainEvent, size: ExtensionPopupResizeMessage) => {
      const current = activePopup;
      if (
        current === null ||
        current.window.isDestroyed() ||
        current.window.webContents !== event.sender
      ) {
        return;
      }
      if (
        !isRecord(size) ||
        typeof size.width !== "number" ||
        typeof size.height !== "number" ||
        !Number.isFinite(size.width) ||
        !Number.isFinite(size.height)
      ) {
        return;
      }
      const mainWin = current.window.getParentWindow();
      const mainBounds =
        mainWin && !mainWin.isDestroyed() ? mainWin.getBounds() : current.window.getBounds();
      const workArea = screen.getDisplayMatching(mainBounds).workArea;
      const zoomFactor =
        mainWin && !mainWin.isDestroyed() ? mainWin.webContents.getZoomFactor() : 1;
      const nextBounds = computeAnchoredPopupBounds({
        ...(current.anchor === undefined ? {} : { anchor: current.anchor }),
        mainWindowBounds: mainBounds,
        workArea,
        width: size.width,
        height: size.height,
        zoomFactor,
      });
      current.window.setBounds(nextBounds, false);
    };
    ipcMain.on(EXTENSION_NATIVE_DISCONNECT_CHANNEL, onNativeDisconnect);
    ipcMain.on(EXTENSION_POPUP_RESIZE_CHANNEL, onPopupResize);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        ipcMain.removeHandler(EXTENSION_CALL_CHANNEL);
        ipcMain.removeHandler(EXTENSION_NATIVE_CONNECT_CHANNEL);
        ipcMain.removeHandler(EXTENSION_NATIVE_POST_CHANNEL);
        ipcMain.off(EXTENSION_NATIVE_DISCONNECT_CHANNEL, onNativeDisconnect);
        ipcMain.off(EXTENSION_POPUP_RESIZE_CHANNEL, onPopupResize);
      }),
    );
  }

  yield* previewManager.subscribeNavigationEvents((event) => {
    const timeStamp = runSync(Clock.currentTimeMillis);
    switch (event.kind) {
      case "before-navigate":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onBeforeNavigate",
          args: [
            {
              tabId: event.webContentsId,
              url: event.url,
              frameId: event.isMainFrame ? 0 : 1,
              parentFrameId: event.isMainFrame ? -1 : 0,
              timeStamp,
            },
          ],
        });
        break;
      case "committed":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onCommitted",
          args: [
            {
              tabId: event.webContentsId,
              url: event.url,
              frameId: event.isMainFrame ? 0 : 1,
              transitionType: "link",
              transitionQualifiers: [],
              timeStamp,
            },
          ],
        });
        break;
      case "dom-ready":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onDOMContentLoaded",
          args: [{ tabId: event.webContentsId, url: event.url, frameId: 0, timeStamp }],
        });
        break;
      case "completed":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onCompleted",
          args: [{ tabId: event.webContentsId, url: event.url, frameId: 0, timeStamp }],
        });
        break;
      case "error":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onErrorOccurred",
          args: [
            {
              tabId: event.webContentsId,
              url: event.url,
              frameId: 0,
              error: event.errorDescription ?? "Load failed",
              timeStamp,
            },
          ],
        });
        break;
      case "history-state-updated":
        broadcastSessionEvent(event.session, {
          api: "webNavigation",
          event: "onHistoryStateUpdated",
          args: [
            {
              tabId: event.webContentsId,
              url: event.url,
              frameId: 0,
              transitionType: "link",
              transitionQualifiers: [],
              timeStamp,
            },
          ],
        });
        break;
      case "tab-activated":
        broadcastSessionEvent(event.session, {
          api: "tabs",
          event: "onActivated",
          args: [{ tabId: event.webContentsId, windowId: EXTENSION_WINDOW_ID }],
        });
        break;
      case "tab-updated":
        broadcastSessionEvent(event.session, {
          api: "tabs",
          event: "onUpdated",
          args: [
            event.webContentsId,
            {
              url: event.url,
              ...(event.title === undefined ? {} : { title: event.title }),
              status: "complete",
            },
            {
              id: event.webContentsId,
              windowId: EXTENSION_WINDOW_ID,
              url: event.url,
              title: event.title ?? "",
              status: "complete",
              active: event.active === true,
              incognito: false,
            },
          ],
        });
        break;
      case "tab-created":
        broadcastSessionEvent(event.session, {
          api: "tabs",
          event: "onCreated",
          args: [
            {
              id: event.webContentsId,
              windowId: EXTENSION_WINDOW_ID,
              url: event.url,
              title: event.title ?? "",
              status: "loading",
              active: event.active === true,
              incognito: false,
            },
          ],
        });
        break;
      case "tab-removed":
        broadcastSessionEvent(event.session, {
          api: "tabs",
          event: "onRemoved",
          args: [event.webContentsId, { windowId: EXTENSION_WINDOW_ID, isWindowClosing: false }],
        });
        break;
    }
  });

  const attachSession = Effect.fn("DesktopExtensionHost.attachSession")(
    (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly bindingKey: string;
      readonly session: Session;
    }) =>
      Effect.sync(() => {
        let state = sessionsBySession.get(input.session);
        if (state === undefined) {
          state = {
            environmentId: input.environmentId,
            profileId: input.profileId,
            bindingKey: input.bindingKey,
            session: input.session,
            suspended: false,
            nativeMessagingEnabled: false,
            extensionsById: new Map(),
            extensionIdByElectronId: new Map(),
            boundServiceWorkerIds: new Set(),
            extensionFrames: new Set(),
          };
          sessionsBySession.set(input.session, state);
        }
        sessionsByBinding.set(input.bindingKey, state);

        if (attachedSessions.has(input.session)) return;
        attachedSessions.add(input.session);

        const preloadPath = environment.extensionPreloadPath;
        if (
          typeof preloadPath === "string" &&
          preloadPath.length > 0 &&
          NodeFS.existsSync(preloadPath) &&
          typeof input.session.registerPreloadScript === "function"
        ) {
          const existingIds = new Set(
            (input.session.getPreloadScripts?.() ?? []).map((script) => script.id),
          );
          if (!existingIds.has("cocode-ext-sw")) {
            input.session.registerPreloadScript({
              id: "cocode-ext-sw",
              type: "service-worker",
              filePath: preloadPath,
              matches: ["chrome-extension://*/*"],
            });
          }
          if (!existingIds.has("cocode-ext-frame")) {
            input.session.registerPreloadScript({
              id: "cocode-ext-frame",
              type: "frame",
              filePath: preloadPath,
              matches: ["chrome-extension://*/*"],
            });
          }
        }

        const capturedState = state;
        if (input.session.serviceWorkers && typeof input.session.serviceWorkers.on === "function") {
          input.session.serviceWorkers.on("running-status-changed", (details) => {
            if (details.runningStatus === "starting" || details.runningStatus === "running") {
              bindServiceWorker(
                capturedState,
                input.session.serviceWorkers.getWorkerFromVersionID(details.versionId),
              );
            } else if (details.runningStatus === "stopped") {
              capturedState.boundServiceWorkerIds.delete(details.versionId);
              releasePortsMatching(
                (owner) =>
                  owner.bindingKey === capturedState.bindingKey &&
                  owner.serviceWorkerVersionId === details.versionId,
                true,
              );
            }
          });
          const running = input.session.serviceWorkers.getAllRunning();
          for (const versionIdStr of Object.keys(running)) {
            bindServiceWorker(
              capturedState,
              input.session.serviceWorkers.getWorkerFromVersionID(Number(versionIdStr)),
            );
          }
        }
      }),
  );

  const syncLoadedExtensions = Effect.fn("DesktopExtensionHost.syncLoadedExtensions")(function* (
    input: SyncLoadedExtensionsInput,
  ) {
    yield* attachSession({
      environmentId: input.environmentId,
      profileId: input.profileId,
      bindingKey: input.bindingKey,
      session: input.session,
    });
    const state = sessionsBySession.get(input.session)!;
    state.suspended = input.suspended;
    state.nativeMessagingEnabled = input.nativeMessagingEnabled;
    if (input.checkNativeMessagingGate !== undefined) {
      state.checkNativeMessagingGate = input.checkNativeMessagingGate;
    }

    const installedById = new Map(input.installed.map((ext) => [ext.extensionId, ext]));
    const loadedById = new Map(input.loaded.map((item) => [item.extensionId, item]));

    const removedIds: Array<BrowserExtensionId> = [];
    for (const [extId, existing] of state.extensionsById.entries()) {
      const nextLoaded = loadedById.get(extId);
      if (
        input.suspended ||
        nextLoaded === undefined ||
        nextLoaded.directory !== existing.installDir ||
        nextLoaded.electronId !== existing.electronId
      ) {
        removedIds.push(extId);
      }
    }

    if (input.suspended) {
      if (activePopup?.bindingKey === input.bindingKey) {
        closeActivePopup(activePopup.popupId);
      }
      releasePortsMatching((owner) => owner.bindingKey === input.bindingKey, false);
      yield* nativeMessaging.killForBinding(input.bindingKey);
      yield* previewManager.closeExtensionSessionTabs(input.session);
    } else {
      for (const extId of removedIds) {
        const existing = state.extensionsById.get(extId);
        if (existing === undefined) continue;
        if (activePopup?.bindingKey === input.bindingKey && activePopup.extensionId === extId) {
          closeActivePopup(activePopup.popupId);
        }
        releasePortsMatching(
          (owner) =>
            owner.bindingKey === input.bindingKey && owner.electronId === existing.electronId,
          false,
        );
        yield* nativeMessaging.killForExtension(input.bindingKey, existing.electronId);
        yield* previewManager.closeExtensionSessionTabs(input.session, existing.electronId);
      }
    }

    for (const extId of removedIds) {
      const existing = state.extensionsById.get(extId);
      if (existing !== undefined) {
        state.extensionIdByElectronId.delete(existing.electronId);
        state.extensionsById.delete(extId);
      }
    }

    if (!input.suspended) {
      for (const item of input.loaded) {
        const installed = installedById.get(item.extensionId);
        if (installed === undefined) continue;
        const existing = state.extensionsById.get(item.extensionId);
        if (
          existing !== undefined &&
          existing.installDir === item.directory &&
          existing.electronId === item.electronId
        ) {
          state.extensionsById.set(item.extensionId, { ...existing, installed });
          continue;
        }
        const entry: LoadedHostExtension = {
          extensionId: item.extensionId,
          electronId: item.electronId,
          installDir: item.directory,
          installed,
          defaultAction: {},
          tabActionOverrides: new Map(),
          contextMenus: new Map(),
        };
        state.extensionsById.set(item.extensionId, entry);
        state.extensionIdByElectronId.set(item.electronId, item.extensionId);
      }
    }

    emitStateChange(state);
  });

  const triggerAction = Effect.fn("DesktopExtensionHost.triggerAction")(function* (input: {
    readonly environmentId: string;
    readonly profileId: string;
    readonly bindingKey: string;
    readonly tabId: string;
    readonly extensionId: BrowserExtensionId;
    readonly anchor?: BrowserExtensionPopupAnchor;
  }): Effect.fn.Return<BrowserExtensionTriggerActionResult, BrowserExtensionError> {
    const state = sessionsByBinding.get(input.bindingKey);
    if (state === undefined) {
      return yield* new BrowserExtensionError({
        reason: "not-found",
        detail: "No active browser session exists for this profile.",
      });
    }
    if (state.suspended) {
      return yield* new BrowserExtensionError({
        reason: "suspended",
        detail:
          "Browser extensions are currently stopped for this profile. Resume extensions first.",
      });
    }
    const extension = state.extensionsById.get(input.extensionId);
    if (extension === undefined) {
      return yield* new BrowserExtensionError({
        reason: "not-found",
        detail: "Extension is not loaded in this browser profile.",
      });
    }

    const tabSnapshot = yield* previewManager.getTabSnapshot(input.tabId);
    if (tabSnapshot !== undefined && tabSnapshot.controller === "agent") {
      return yield* new BrowserExtensionError({
        reason: "agent-controlled",
        detail: "Extension actions cannot run while an agent controls this tab.",
      });
    }

    const tabOverride =
      tabSnapshot !== undefined
        ? extension.tabActionOverrides.get(tabSnapshot.webContentsId)
        : undefined;
    const isEnabled = tabOverride?.enabled ?? extension.defaultAction.enabled ?? true;
    if (!isEnabled) {
      return { outcome: "disabled" };
    }

    const popupPath =
      tabOverride?.popupPath !== undefined
        ? tabOverride.popupPath
        : extension.defaultAction.popupPath !== undefined
          ? extension.defaultAction.popupPath
          : (extension.installed.action?.defaultPopupPath ?? null);

    // Double-clicking the same extension button toggles its open popup closed.
    if (
      activePopup !== null &&
      activePopup.bindingKey === input.bindingKey &&
      activePopup.extensionId === input.extensionId
    ) {
      closeActivePopup(activePopup.popupId);
      return { outcome: "clicked" };
    }

    if (popupPath !== null && popupPath.length > 0) {
      const safePopup = normalizeExtensionRelativePath(popupPath, { allowSuffix: true });
      if (safePopup === null) {
        return yield* new BrowserExtensionError({
          reason: "manifest-unsupported",
          detail: "Extension declares an invalid popup path.",
        });
      }
      closeActivePopup();

      const mainWin = Option.getOrUndefined(yield* previewManager.getMainWindow);
      const mainBounds =
        mainWin && !mainWin.isDestroyed()
          ? mainWin.getBounds()
          : { x: 100, y: 100, width: 1280, height: 800 };
      const workArea = screen.getDisplayMatching(mainBounds).workArea;
      const zoomFactor =
        mainWin && !mainWin.isDestroyed() ? mainWin.webContents.getZoomFactor() : 1;
      const bounds = computeAnchoredPopupBounds({
        ...(input.anchor === undefined ? {} : { anchor: input.anchor }),
        mainWindowBounds: mainBounds,
        workArea,
        width: POPUP_DEFAULT_WIDTH,
        height: POPUP_DEFAULT_HEIGHT,
        zoomFactor,
      });

      const popupUrl = `chrome-extension://${extension.electronId}/${safePopup}`;
      const popupId = NodeCrypto.randomUUID();
      const popupWindow = new BrowserWindow({
        ...(mainWin && !mainWin.isDestroyed() ? { parent: mainWin } : {}),
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        show: false,
        frame: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: true,
        webPreferences: {
          session: state.session,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      const popupState: ActivePopupState = {
        popupId,
        bindingKey: input.bindingKey,
        environmentId: input.environmentId,
        profileId: input.profileId,
        extensionId: input.extensionId,
        electronId: extension.electronId,
        targetTabId: input.tabId,
        window: popupWindow,
        ...(input.anchor === undefined ? {} : { anchor: input.anchor }),
      };
      activePopup = popupState;
      emitStateChange(state);

      const ownOrigin = `chrome-extension://${extension.electronId}/`;
      const routePopupNavigation = (event: Electron.Event, targetUrl: string) => {
        if (targetUrl.startsWith(ownOrigin)) return;
        event.preventDefault();
        const validated = validateExtensionTargetUrl(targetUrl, extension.electronId);
        if (validated.ok) {
          void runPromise(
            previewManager.openExtensionPage({
              tabId: input.tabId,
              url: validated.url,
            }),
          );
          closeActivePopup(popupId);
        }
      };

      popupWindow.webContents.on("will-navigate", routePopupNavigation);
      popupWindow.webContents.on("will-redirect", routePopupNavigation);
      popupWindow.webContents.setWindowOpenHandler((details) => {
        const validated = validateExtensionTargetUrl(details.url, extension.electronId);
        if (validated.ok) {
          void runPromise(
            previewManager.openExtensionPage({
              tabId: input.tabId,
              url: validated.url,
              background: details.disposition === "background-tab",
            }),
          );
          closeActivePopup(popupId);
        }
        return { action: "deny" };
      });
      popupWindow.webContents.on("before-input-event", (_event, keyInput) => {
        if (keyInput.type === "keyDown" && keyInput.key === "Escape") {
          closeActivePopup(popupId);
        }
      });
      popupWindow.on("blur", () => {
        if (activePopup?.popupId !== popupId) return;
        // Keep popup open during OS biometric prompts (e.g. 1Password Touch ID via Native Messaging).
        if (nativeMessaging.hasActiveActivity(input.bindingKey, extension.electronId)) return;
        closeActivePopup(popupId);
      });
      popupWindow.once("closed", () => {
        if (activePopup?.popupId === popupId) {
          activePopup = null;
          emitStateChange(state);
        }
      });
      popupWindow.once("ready-to-show", () => {
        if (!popupWindow.isDestroyed() && activePopup?.popupId === popupId) {
          popupWindow.show();
        }
      });

      yield* Effect.tryPromise({
        try: () => popupWindow.loadURL(popupUrl),
        catch: (cause) => {
          closeActivePopup(popupId);
          return new BrowserExtensionError({
            reason: "runtime-error",
            detail: `Could not open ${extension.installed.name} popup.`,
            cause,
          });
        },
      });
      if (
        !popupWindow.isDestroyed() &&
        !popupWindow.isVisible() &&
        activePopup?.popupId === popupId
      ) {
        popupWindow.show();
      }

      return {
        outcome: "popup",
        popup: {
          popupId,
          extensionId: input.extensionId,
          width: bounds.width,
          height: bounds.height,
        },
      };
    }

    const tabs = yield* previewManager.listSessionTabs(state.session);
    const activeTab = tabSnapshot ?? tabs.find((tab) => tab.active) ?? tabs[0];
    yield* Effect.promise(() =>
      sendEventToExtension(
        state,
        extension,
        {
          api: "action",
          event: "onClicked",
          args: [activeTab === undefined ? {} : formatChromeTab(activeTab)],
        },
        true,
      ),
    );
    return { outcome: "clicked" };
  });

  const openOptions = Effect.fn("DesktopExtensionHost.openOptions")(function* (input: {
    readonly environmentId: string;
    readonly profileId: string;
    readonly bindingKey: string;
    readonly tabId: string;
    readonly extensionId: BrowserExtensionId;
  }): Effect.fn.Return<void, BrowserExtensionError> {
    const state = sessionsByBinding.get(input.bindingKey);
    if (state === undefined) {
      return yield* new BrowserExtensionError({
        reason: "not-found",
        detail: "No active browser session exists for this profile.",
      });
    }
    if (state.suspended) {
      return yield* new BrowserExtensionError({
        reason: "suspended",
        detail:
          "Browser extensions are currently stopped for this profile. Resume extensions first.",
      });
    }
    const extension = state.extensionsById.get(input.extensionId);
    if (extension === undefined) {
      return yield* new BrowserExtensionError({
        reason: "not-found",
        detail: "Extension is not loaded in this browser profile.",
      });
    }
    const tabSnapshot =
      input.tabId.length > 0 ? yield* previewManager.getTabSnapshot(input.tabId) : undefined;
    if (tabSnapshot !== undefined && tabSnapshot.controller === "agent") {
      return yield* new BrowserExtensionError({
        reason: "agent-controlled",
        detail: "Extension options cannot open from an agent-controlled tab.",
      });
    }
    const rawOptionsPath = extension.installed.optionsPagePath;
    if (rawOptionsPath === undefined) {
      return yield* new BrowserExtensionError({
        reason: "not-found",
        detail: `${extension.installed.name} does not provide an options page.`,
      });
    }
    const safePath = normalizeExtensionRelativePath(rawOptionsPath, { allowSuffix: true });
    if (safePath === null) {
      return yield* new BrowserExtensionError({
        reason: "manifest-unsupported",
        detail: "Extension declares an invalid options page path.",
      });
    }
    yield* previewManager.openExtensionPage({
      ...(input.tabId.length > 0 ? { tabId: input.tabId } : {}),
      url: `chrome-extension://${extension.electronId}/${safePath}`,
    });
  });

  const getContextMenuItemsForContents = (
    contents: WebContents,
    params: ContextMenuParams,
  ): ReadonlyArray<MenuItemConstructorOptions> => {
    const state = sessionsBySession.get(contents.session);
    if (state === undefined || state.suspended) return [];
    const pageUrl = params.pageURL || contents.getURL();
    const groups: Array<MenuItemConstructorOptions> = [];

    for (const extension of state.extensionsById.values()) {
      if (extension.contextMenus.size === 0) continue;
      const matching = [...extension.contextMenus.values()].filter((item) => {
        if (!item.visible) return false;
        if (!matchesContextMenuContexts(item.contexts, params)) return false;
        if (
          item.documentUrlPatterns !== undefined &&
          item.documentUrlPatterns.length > 0 &&
          !item.documentUrlPatterns.some((pattern) => matchUrlPattern(pageUrl, pattern))
        ) {
          return false;
        }
        return true;
      });
      if (matching.length === 0) continue;

      const toMenuOption = (item: ContextMenuEntry): MenuItemConstructorOptions => {
        if (item.type === "separator") return { type: "separator" };
        const label = item.title.replaceAll("%s", params.selectionText.trim().slice(0, 40));
        return {
          label,
          enabled: item.enabled,
          ...(item.type === "checkbox" || item.type === "radio"
            ? { type: item.type, checked: item.checked === true }
            : {}),
          click: () => {
            const clickInfo = {
              menuItemId: item.id,
              editable: params.isEditable,
              pageUrl,
              ...(params.linkURL ? { linkUrl: params.linkURL } : {}),
              ...(params.srcURL ? { srcUrl: params.srcURL } : {}),
              ...(params.selectionText ? { selectionText: params.selectionText } : {}),
              ...(params.mediaType !== "none" ? { mediaType: params.mediaType } : {}),
            };
            const tabInfo = {
              id: contents.id,
              windowId: EXTENSION_WINDOW_ID,
              url: contents.getURL(),
              title: contents.getTitle(),
              active: true,
              incognito: false,
            };
            void sendEventToExtension(
              state,
              extension,
              { api: "contextMenus", event: "onClicked", args: [clickInfo, tabInfo] },
              true,
            );
          },
        };
      };

      const topLevel = matching.filter((item) => item.parentId === undefined);
      if (topLevel.length === 1 && matching.length === 1) {
        groups.push(toMenuOption(topLevel[0]!));
      } else {
        groups.push({
          label: extension.installed.name,
          submenu: matching.map(toMenuOption),
        });
      }
    }

    return groups;
  };

  const closePopup = Effect.fn("DesktopExtensionHost.closePopup")((popupId?: string) =>
    Effect.sync(() => {
      closeActivePopup(popupId);
    }),
  );

  const subscribeStateChanges = Effect.fn("DesktopExtensionHost.subscribeStateChanges")(
    (listener: (event: DesktopPreviewExtensionStateChangeEvent) => Effect.Effect<void>) =>
      Effect.acquireRelease(
        Ref.update(stateListenersRef, (listeners) => new Set([...listeners, listener])),
        () =>
          Ref.update(stateListenersRef, (listeners) => {
            const next = new Set(listeners);
            next.delete(listener);
            return next;
          }),
      ).pipe(Effect.asVoid),
  );

  const dispatchShortcutCommand = (event: {
    readonly session: Session;
    readonly tabId: string;
    readonly webContents: WebContents;
    readonly input: Electron.Input;
  }): boolean => {
    const sessionState = sessionsBySession.get(event.session);
    if (sessionState === undefined || sessionState.suspended) return false;
    for (const extension of sessionState.extensionsById.values()) {
      if (!extension.installed.enabled) continue;
      for (const command of extension.installed.commands ?? []) {
        if (!command.suggestedKey) continue;
        if (
          !matchesChromeCommandShortcut(command.suggestedKey, event.input, environment.platform)
        ) {
          continue;
        }
        if (command.name === "_execute_action" || command.name === "_execute_browser_action") {
          void runPromise(
            triggerAction({
              environmentId: sessionState.environmentId,
              profileId: sessionState.profileId,
              bindingKey: sessionState.bindingKey,
              tabId: event.tabId,
              extensionId: extension.installed.extensionId,
            }).pipe(Effect.ignore),
          );
          return true;
        }
        void runPromise(
          previewManager.getTabSnapshot(event.tabId).pipe(
            Effect.andThen((snapshot) =>
              snapshot?.controller === "agent"
                ? Effect.void
                : Effect.promise(() =>
                    sendEventToExtension(
                      sessionState,
                      extension,
                      {
                        api: "commands",
                        event: "onCommand",
                        args:
                          snapshot === undefined
                            ? [command.name]
                            : [command.name, formatChromeTab(snapshot)],
                      },
                      true,
                    ),
                  ),
            ),
            Effect.ignore,
          ),
        );
        return true;
      }
    }
    return false;
  };
  yield* previewManager.setExtensionShortcutInterceptor(dispatchShortcutCommand);

  const shutdown = Effect.gen(function* () {
    yield* previewManager.setExtensionShortcutInterceptor(null);
    closeActivePopup();
    yield* nativeMessaging.killAll;
  });

  yield* Effect.addFinalizer(() => shutdown.pipe(Effect.ignore));

  return DesktopExtensionHost.of({
    attachSession,
    syncLoadedExtensions,
    updateProfileFlags: Effect.fn("DesktopExtensionHost.updateProfileFlags")(function* (input) {
      const state = sessionsByBinding.get(input.bindingKey);
      if (state === undefined) return;
      state.suspended = input.suspended;
      state.nativeMessagingEnabled = input.nativeMessagingEnabled;
      if (!input.nativeMessagingEnabled || input.suspended) {
        releasePortsMatching((owner) => owner.bindingKey === input.bindingKey, true);
        yield* nativeMessaging.killForBinding(input.bindingKey);
      }
      emitStateChange(state);
    }),
    listActions: Effect.fn("DesktopExtensionHost.listActions")(function* (input) {
      const state = sessionsByBinding.get(input.bindingKey);
      const tabSnapshot =
        input.tabId !== undefined ? yield* previewManager.getTabSnapshot(input.tabId) : undefined;
      const actions = input.installed
        .filter((ext) => ext.enabled)
        .map((ext) =>
          buildRuntimeAction(
            ext,
            state?.extensionsById.get(ext.extensionId),
            input.suspended,
            tabSnapshot?.webContentsId,
          ),
        );
      return {
        suspended: input.suspended,
        nativeMessagingEnabled: input.nativeMessagingEnabled,
        actions,
      };
    }),
    triggerAction,
    closePopup,
    openOptions,
    getContextMenuItemsForContents,
    subscribeStateChanges,
    shutdown,
  });
});

export const layer = Layer.effect(DesktopExtensionHost, make());
