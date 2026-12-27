// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Manages Playwright CDP extension popup targets and their unattached TTL timers.
import * as NodeCrypto from "node:crypto";

import {
  BrowserExtensionError,
  type BrowserExtensionId,
  type BrowserExtensionTriggerActionResult,
  normalizeExtensionRelativePath,
} from "@cocode/contracts/browserExtension";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { BrowserContext, CDPSession, Page } from "playwright-core";

export const SERVER_EXTENSION_POPUP_MIN_WIDTH = 240;
export const SERVER_EXTENSION_POPUP_MAX_WIDTH = 800;
export const SERVER_EXTENSION_POPUP_MIN_HEIGHT = 120;
export const SERVER_EXTENSION_POPUP_MAX_HEIGHT = 600;
export const SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS = 1_500;
const POPUP_DEFAULT_WIDTH = 380;
const POPUP_DEFAULT_HEIGHT = 520;
const POPUP_DISCOVERY_TIMEOUT_MS = 1_200;
const POPUP_UNATTACHED_TTL_MS = 15_000;
const POPUP_OUTPUT_CAPACITY = 32;
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const isBrowserExtensionError = Schema.is(BrowserExtensionError);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(Math.round(value), min), max);

export function clampPopupDimensions(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : POPUP_DEFAULT_WIDTH;
  const safeH = Number.isFinite(height) && height > 0 ? height : POPUP_DEFAULT_HEIGHT;
  return {
    width: clamp(safeW, SERVER_EXTENSION_POPUP_MIN_WIDTH, SERVER_EXTENSION_POPUP_MAX_WIDTH),
    height: clamp(safeH, SERVER_EXTENSION_POPUP_MIN_HEIGHT, SERVER_EXTENSION_POPUP_MAX_HEIGHT),
  };
}

export function parseVerifiedExtensionPageUrl(
  rawUrl: string,
  allowedExtensionIds: ReadonlySet<string>,
): { readonly extensionId: BrowserExtensionId; readonly url: string } | null {
  const pathPart = rawUrl.split(/[?#]/, 1)[0] ?? "";
  if (/(?:^|\/)\.\.(?:\/|$)|\\|%2e%2e/i.test(pathPart)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "chrome-extension:") return null;
  const id = parsed.hostname.toLowerCase();
  if (!EXTENSION_ID_PATTERN.test(id) || !allowedExtensionIds.has(id)) return null;
  const rawRel = `${parsed.pathname.replace(/^\/+/, "")}${parsed.search}${parsed.hash}`;
  const safeRel = normalizeExtensionRelativePath(rawRel, { allowSuffix: true });
  if (safeRel === null) return null;
  return {
    extensionId: id,
    url: `chrome-extension://${id}/${safeRel}`,
  };
}

interface RawCdpChildSession {
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  on(event: string, listener: (payload: Record<string, unknown>) => void): void;
  off?(event: string, listener: (payload: Record<string, unknown>) => void): void;
  removeListener?(event: string, listener: (payload: Record<string, unknown>) => void): void;
}

interface RawCdpParentSession {
  createChildSession(sessionId: string): RawCdpChildSession;
}

const createChildCdpSession = (
  browserCdp: CDPSession,
  sessionId: string,
): RawCdpChildSession | null => {
  if (!Predicate.hasProperty(browserCdp, "_connection")) return null;
  const connection = browserCdp._connection;
  if (!Predicate.isObject(connection) || typeof connection["toImpl"] !== "function") return null;
  const impl = (connection["toImpl"] as (client: unknown) => unknown)(browserCdp);
  if (!Predicate.isObject(impl)) return null;
  const rawSession = impl["_session"] as RawCdpParentSession | undefined;
  if (!rawSession || typeof rawSession.createChildSession !== "function") return null;
  return rawSession.createChildSession(sessionId);
};

export type ServerExtensionPopupOutput =
  | {
      readonly _tag: "frame";
      readonly data: Buffer;
      readonly ack: Effect.Effect<void>;
      readonly onReceived?: () => void;
    }
  | {
      readonly _tag: "viewport";
      readonly width: number;
      readonly height: number;
    }
  | { readonly _tag: "gone" };

export interface ServerExtensionPopupViewer {
  readonly output: Queue.Dequeue<ServerExtensionPopupOutput>;
  readonly input: (message: unknown) => Effect.Effect<void>;
  readonly setFrameCap: (maxWidth: number, maxHeight: number) => Effect.Effect<void>;
}

interface ActivePopupSession {
  readonly popupId: string;
  readonly threadId: string;
  readonly tabId: string;
  readonly profileId: string;
  readonly extensionId: BrowserExtensionId;
  readonly targetId: string;
  readonly cdpSessionId: string;
  readonly browserCdp: CDPSession;
  readonly childCdp: RawCdpChildSession;
  width: number;
  height: number;
  attached: boolean;
  closed: boolean;
  unattachedTimer: ReturnType<typeof setTimeout> | undefined;
  viewerQueue: Queue.Queue<ServerExtensionPopupOutput> | null;
  cleanupListener: (() => void) | undefined;
}

interface TargetInfoLike {
  readonly targetId: string;
  readonly type: string;
  readonly url: string;
  readonly browserContextId?: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const modifiersOf = (message: Record<string, unknown>): number => {
  const bitmask = message["modifiers"];
  if (typeof bitmask === "number" && Number.isFinite(bitmask)) {
    return Math.trunc(bitmask) & 0xf;
  }
  return (
    (message["altKey"] ? 1 : 0) |
    (message["ctrlKey"] ? 2 : 0) |
    (message["metaKey"] ? 4 : 0) |
    (message["shiftKey"] ? 8 : 0)
  );
};

// Linux/headless Chromium needs commands for Cmd editing shortcuts and Ctrl copy/cut.
export const editingCommand = (key: string, modifiers: number) => {
  const modifier = modifiers & 0b0111;
  if (modifier !== 2 && modifier !== 4) return null;
  const lower = key.toLowerCase();
  const command =
    lower === "c"
      ? "copy"
      : lower === "x"
        ? "cut"
        : modifier !== 4
          ? null
          : lower === "a"
            ? "selectAll"
            : lower === "z"
              ? modifiers & 8
                ? "redo"
                : "undo"
              : null;
  return command ? { commands: [command] } : null;
};

const measurePopupSize = async (
  childCdp: RawCdpChildSession,
): Promise<{ readonly width: number; readonly height: number } | null> => {
  try {
    const evalResult = await childCdp.send("Runtime.evaluate", {
      expression:
        "(() => { const b = document.body; const r = document.documentElement; return { w: Math.ceil(Math.max(b?.scrollWidth || 0, b?.offsetWidth || 0, r?.scrollWidth || 0)), h: Math.ceil(Math.max(b?.scrollHeight || 0, b?.offsetHeight || 0, r?.scrollHeight || 0)) }; })()",
      returnByValue: true,
    });
    const result = asRecord(evalResult["result"]);
    const value = asRecord(result?.["value"]);
    if (!value) return null;
    const w = num(value["w"]);
    const h = num(value["h"]);
    if (w <= 0 || h <= 0) return null;
    return clampPopupDimensions(w, h);
  } catch {
    return null;
  }
};

const resolveTabTargetId = async (
  browserCdp: CDPSession,
  context: BrowserContext,
  page: Page,
): Promise<{ readonly tabTargetId: string; readonly browserContextId?: string } | null> => {
  const pageCdp = await context.newCDPSession(page);
  let pageTargetInfo: TargetInfoLike;
  try {
    const res = (await pageCdp.send("Target.getTargetInfo")) as {
      readonly targetInfo: TargetInfoLike;
    };
    pageTargetInfo = res.targetInfo;
  } finally {
    await pageCdp.detach().catch(Function.constVoid);
  }

  const { targetInfos } = (await browserCdp.send("Target.getTargets", {
    filter: [{ type: "tab" }],
  })) as { readonly targetInfos: ReadonlyArray<TargetInfoLike> };

  const inContext =
    pageTargetInfo.browserContextId !== undefined
      ? targetInfos.filter((t) => t.browserContextId === pageTargetInfo.browserContextId)
      : targetInfos;
  const pageUrl = page.url();
  const byUrl = inContext.filter((t) => t.url === pageUrl);
  if (byUrl.length === 1) {
    return {
      tabTargetId: byUrl[0]!.targetId,
      ...(pageTargetInfo.browserContextId === undefined
        ? {}
        : { browserContextId: pageTargetInfo.browserContextId }),
    };
  }

  const candidates = byUrl.length > 0 ? byUrl : inContext;
  for (const candidate of candidates) {
    try {
      const { sessionId } = (await browserCdp.send("Target.attachToTarget", {
        targetId: candidate.targetId,
        flatten: true,
      })) as { readonly sessionId: string };
      const child = createChildCdpSession(browserCdp, sessionId);
      let matched = false;
      if (child !== null) {
        const attached = new Set<string>();
        const onAttached = (ev: Record<string, unknown>) => {
          const info = asRecord(ev["targetInfo"]);
          if (typeof info?.["targetId"] === "string") attached.add(info["targetId"]);
        };
        child.on("Target.attachedToTarget", onAttached);
        await child
          .send("Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
          })
          .catch(Function.constVoid);
        matched = attached.has(pageTargetInfo.targetId);
      }
      await browserCdp.send("Target.detachFromTarget", { sessionId }).catch(Function.constVoid);
      if (matched) {
        return {
          tabTargetId: candidate.targetId,
          ...(pageTargetInfo.browserContextId === undefined
            ? {}
            : { browserContextId: pageTargetInfo.browserContextId }),
        };
      }
    } catch {
      // Try next candidate.
    }
  }

  const fallback = candidates[0];
  if (fallback === undefined) return null;
  return {
    tabTargetId: fallback.targetId,
    ...(pageTargetInfo.browserContextId === undefined
      ? {}
      : { browserContextId: pageTargetInfo.browserContextId }),
  };
};

export interface ServerExtensionPopupsOptions {
  readonly onInteraction?: (context: {
    readonly threadId: string;
    readonly tabId: string;
    readonly profileId: string;
  }) => void;
}

export class ServerExtensionPopups {
  private readonly popups = new Map<string, ActivePopupSession>();
  private readonly triggerLocks = new Map<string, Promise<void>>();
  private readonly onInteraction: ServerExtensionPopupsOptions["onInteraction"];

  constructor(options?: ServerExtensionPopupsOptions) {
    this.onInteraction = options?.onInteraction;
  }

  runForProfile<A>(profileId: string, work: () => Promise<A>): Promise<A> {
    return this.runSerialized(profileId, work);
  }

  private runSerialized<A>(profileId: string, work: () => Promise<A>): Promise<A> {
    const previous =
      this.triggerLocks.get(profileId)?.catch(Function.constVoid) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(Function.constVoid, Function.constVoid);
    this.triggerLocks.set(profileId, tail);
    void tail.finally(() => {
      if (this.triggerLocks.get(profileId) === tail) {
        this.triggerLocks.delete(profileId);
      }
    });
    return result;
  }

  private scheduleUnattachedExpiry(popup: ActivePopupSession, ttlMs: number): void {
    if (popup.unattachedTimer !== undefined) {
      clearTimeout(popup.unattachedTimer);
    }
    popup.unattachedTimer = setTimeout(() => {
      if (!popup.attached && !popup.closed) {
        void this.destroyPopup(popup);
      }
    }, ttlMs);
  }

  private async destroyPopup(popup: ActivePopupSession): Promise<void> {
    if (popup.closed) return;
    popup.closed = true;
    this.popups.delete(popup.popupId);
    if (popup.unattachedTimer !== undefined) {
      clearTimeout(popup.unattachedTimer);
      popup.unattachedTimer = undefined;
    }
    popup.cleanupListener?.();
    popup.cleanupListener = undefined;
    if (popup.viewerQueue !== null) {
      Queue.offerUnsafe(popup.viewerQueue, { _tag: "gone" });
      popup.viewerQueue = null;
    }
    await popup.childCdp.send("Page.stopScreencast").catch(Function.constVoid);
    await popup.browserCdp
      .send("Target.closeTarget", { targetId: popup.targetId })
      .catch(Function.constVoid);
    await popup.browserCdp
      .send("Target.detachFromTarget", { sessionId: popup.cdpSessionId })
      .catch(Function.constVoid);
    await popup.browserCdp.detach().catch(Function.constVoid);
  }

  async triggerAction(input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly profileId: string;
    readonly extensionId: BrowserExtensionId;
    readonly page: Page;
    readonly onExecute?: () => void | Promise<void>;
  }): Promise<BrowserExtensionTriggerActionResult> {
    return this.runSerialized(input.profileId, async () => {
      await input.onExecute?.();
      // Clicking the same extension action while its popup is open toggles it closed.
      const existingSame = [...this.popups.values()].find(
        (popup) =>
          popup.threadId === input.threadId &&
          popup.tabId === input.tabId &&
          popup.extensionId === input.extensionId,
      );
      if (existingSame !== undefined) {
        await this.destroyPopup(existingSame);
        return { outcome: "clicked" as const };
      }

      const context = input.page.context();
      const browser = context.browser();
      if (!browser) {
        throw new BrowserExtensionError({
          reason: "runtime-error",
          detail: "The browser context for this tab is no longer available.",
        });
      }

      const browserCdp = await browser.newBrowserCDPSession();
      let keepBrowserCdp = false;
      try {
        await input.page.bringToFront().catch(Function.constVoid);
        const resolved = await resolveTabTargetId(browserCdp, context, input.page);
        if (resolved === null) {
          throw new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Could not locate Chrome tab target for extension action.",
          });
        }

        const expectedPrefix = `chrome-extension://${input.extensionId}/`;
        const { targetInfos: beforeTargets } = (await browserCdp.send("Target.getTargets")) as {
          readonly targetInfos: ReadonlyArray<TargetInfoLike>;
        };
        const existingTargetIds = new Set(beforeTargets.map((t) => t.targetId));
        const beforeTabTargetIds = new Set(
          beforeTargets.filter((t) => t.type === "tab").map((t) => t.targetId),
        );
        const beforePages = new Set(typeof context.pages === "function" ? context.pages() : []);

        await browserCdp.send("Target.setDiscoverTargets", { discover: true });

        let settled = false;
        let resolvePopup!: (target: TargetInfoLike | null) => void;
        const popupPromise = new Promise<TargetInfoLike | null>((resolve) => {
          resolvePopup = (target) => {
            if (settled) return;
            settled = true;
            resolve(target);
          };
        });

        const inspectedTargetIds = new Set<string>();
        const isBrowserTabPageTarget = async (candidate: TargetInfoLike): Promise<boolean> => {
          const currentPages = typeof context.pages === "function" ? context.pages() : [];
          for (const candidatePage of currentPages) {
            if (beforePages.has(candidatePage)) continue;
            if (candidatePage.url() === candidate.url) return true;
            try {
              const pageCdp = await context.newCDPSession(candidatePage);
              try {
                const res = (await pageCdp.send("Target.getTargetInfo")) as {
                  readonly targetInfo: TargetInfoLike;
                };
                if (res.targetInfo.targetId === candidate.targetId) return true;
              } finally {
                await pageCdp.detach().catch(Function.constVoid);
              }
            } catch {
              // Ignore closed or unattachable page.
            }
          }
          const tabTargetsRes = (await browserCdp
            .send("Target.getTargets", { filter: [{ type: "tab" }] })
            .catch(() => ({ targetInfos: [] }))) as {
            readonly targetInfos: ReadonlyArray<TargetInfoLike>;
          };
          for (const tabTarget of tabTargetsRes.targetInfos) {
            if (beforeTabTargetIds.has(tabTarget.targetId)) continue;
            if (
              resolved.browserContextId !== undefined &&
              tabTarget.browserContextId !== undefined &&
              tabTarget.browserContextId !== resolved.browserContextId
            ) {
              continue;
            }
            if (tabTarget.url === candidate.url) return true;
            try {
              const { sessionId } = (await browserCdp.send("Target.attachToTarget", {
                targetId: tabTarget.targetId,
                flatten: true,
              })) as { readonly sessionId: string };
              const child = createChildCdpSession(browserCdp, sessionId);
              let ownsCandidate = false;
              if (child !== null) {
                const onAttached = (ev: Record<string, unknown>) => {
                  const info = asRecord(ev["targetInfo"]);
                  if (info?.["targetId"] === candidate.targetId) ownsCandidate = true;
                };
                child.on("Target.attachedToTarget", onAttached);
                await child
                  .send("Target.setAutoAttach", {
                    autoAttach: true,
                    waitForDebuggerOnStart: false,
                    flatten: true,
                  })
                  .catch(Function.constVoid);
              }
              await browserCdp
                .send("Target.detachFromTarget", { sessionId })
                .catch(Function.constVoid);
              if (ownsCandidate) return true;
            } catch {
              // Ignore transient tab target inspection errors.
            }
          }
          return false;
        };

        const matchPopup = (info: TargetInfoLike | undefined) => {
          if (settled || !info) return;
          if (existingTargetIds.has(info.targetId)) return;
          if (info.type !== "page") return;
          if (!info.url.startsWith(expectedPrefix)) return;
          if (
            resolved.browserContextId !== undefined &&
            info.browserContextId !== undefined &&
            info.browserContextId !== resolved.browserContextId
          ) {
            return;
          }
          if (inspectedTargetIds.has(info.targetId)) return;
          inspectedTargetIds.add(info.targetId);
          void isBrowserTabPageTarget(info).then((isTab) => {
            if (settled) return;
            if (isTab) {
              // Extension action ran onClicked -> chrome.tabs.create; leave the full tab alone.
              resolvePopup(null);
              return;
            }
            resolvePopup(info);
          });
        };

        const onCreated = (ev: { readonly targetInfo: TargetInfoLike }) =>
          matchPopup(ev.targetInfo);
        const onChanged = (ev: { readonly targetInfo: TargetInfoLike }) =>
          matchPopup(ev.targetInfo);
        browserCdp.on("Target.targetCreated", onCreated);
        browserCdp.on("Target.targetInfoChanged", onChanged);

        const discoveryTimer = setTimeout(() => resolvePopup(null), POPUP_DISCOVERY_TIMEOUT_MS);
        try {
          await browserCdp.send(
            "Extensions.triggerAction" as never,
            {
              id: input.extensionId,
              targetId: resolved.tabTargetId,
            } as never,
          );
          const popupTarget = await popupPromise;
          if (popupTarget === null) {
            return { outcome: "clicked" as const };
          }

          // Close any other open popup for this profile before tracking the new one.
          await this.closeForProfile(input.profileId);

          const { sessionId } = (await browserCdp.send("Target.attachToTarget", {
            targetId: popupTarget.targetId,
            flatten: true,
          })) as { readonly sessionId: string };
          const childCdp = createChildCdpSession(browserCdp, sessionId);
          if (childCdp === null) {
            await browserCdp
              .send("Target.closeTarget", { targetId: popupTarget.targetId })
              .catch(Function.constVoid);
            throw new BrowserExtensionError({
              reason: "runtime-error",
              detail: "Could not attach CDP session to extension popup.",
            });
          }

          await childCdp.send("Page.enable").catch(Function.constVoid);
          const measured = (await measurePopupSize(childCdp)) ?? {
            width: POPUP_DEFAULT_WIDTH,
            height: POPUP_DEFAULT_HEIGHT,
          };
          await childCdp
            .send("Emulation.setDeviceMetricsOverride", {
              width: measured.width,
              height: measured.height,
              deviceScaleFactor: 2,
              mobile: false,
            })
            .catch(Function.constVoid);

          const popupId = NodeCrypto.randomUUID();
          const popup: ActivePopupSession = {
            popupId,
            threadId: input.threadId,
            tabId: input.tabId,
            profileId: input.profileId,
            extensionId: input.extensionId,
            targetId: popupTarget.targetId,
            cdpSessionId: sessionId,
            browserCdp,
            childCdp,
            width: measured.width,
            height: measured.height,
            attached: false,
            closed: false,
            unattachedTimer: undefined,
            viewerQueue: null,
            cleanupListener: undefined,
          };

          const onDestroyed = (ev: { readonly targetId: string }) => {
            if (ev.targetId === popupTarget.targetId) {
              void this.destroyPopup(popup);
            }
          };
          browserCdp.on("Target.targetDestroyed", onDestroyed);
          popup.cleanupListener = () => {
            browserCdp.off("Target.targetDestroyed", onDestroyed);
          };
          this.scheduleUnattachedExpiry(popup, POPUP_UNATTACHED_TTL_MS);

          this.popups.set(popupId, popup);
          keepBrowserCdp = true;

          return {
            outcome: "popup" as const,
            popup: {
              popupId,
              extensionId: input.extensionId,
              width: measured.width,
              height: measured.height,
            },
          };
        } finally {
          clearTimeout(discoveryTimer);
          browserCdp.off("Target.targetCreated", onCreated);
          browserCdp.off("Target.targetInfoChanged", onChanged);
        }
      } catch (cause) {
        if (isBrowserExtensionError(cause)) throw cause;
        throw new BrowserExtensionError({
          reason: "runtime-error",
          detail:
            cause instanceof Error
              ? `Could not trigger extension action: ${cause.message}`
              : "Could not trigger extension action.",
          cause,
        });
      } finally {
        if (!keepBrowserCdp) {
          await browserCdp.detach().catch(Function.constVoid);
        }
      }
    });
  }

  attachViewer(input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly popupId: string;
    readonly maxWidth: number;
    readonly maxHeight: number;
    readonly quality: number;
  }): Effect.Effect<ServerExtensionPopupViewer, BrowserExtensionError, Scope.Scope> {
    return attachPopupViewer(
      this.popups,
      (popup) => this.destroyPopup(popup),
      (popup, ttlMs) => this.scheduleUnattachedExpiry(popup, ttlMs),
      (profileId, work) => this.runSerialized(profileId, work),
      this.onInteraction,
      input,
    );
  }

  async closePopup(input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly popupId: string;
  }): Promise<void> {
    const popup = this.popups.get(input.popupId);
    if (popup === undefined) return;
    if (popup.threadId !== input.threadId || popup.tabId !== input.tabId) return;
    await this.destroyPopup(popup);
  }

  async closeForTab(threadId: string, tabId: string): Promise<void> {
    const matching = [...this.popups.values()].filter(
      (popup) => popup.threadId === threadId && popup.tabId === tabId,
    );
    await Promise.allSettled(matching.map((popup) => this.destroyPopup(popup)));
  }

  async closeForProfile(profileId: string): Promise<void> {
    const matching = [...this.popups.values()].filter((popup) => popup.profileId === profileId);
    await Promise.allSettled(matching.map((popup) => this.destroyPopup(popup)));
  }

  async closeAll(): Promise<void> {
    const all = [...this.popups.values()];
    await Promise.allSettled(all.map((popup) => this.destroyPopup(popup)));
  }
}

const attachPopupViewer = Effect.fn("ServerExtensionPopups.attachViewer")(function* (
  popups: ReadonlyMap<string, ActivePopupSession>,
  destroyPopup: (popup: ActivePopupSession) => Promise<void>,
  scheduleUnattachedExpiry: (popup: ActivePopupSession, ttlMs: number) => void,
  runForProfile: <A>(profileId: string, work: () => Promise<A>) => Promise<A>,
  onInteraction: ServerExtensionPopupsOptions["onInteraction"],
  input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly popupId: string;
    readonly maxWidth: number;
    readonly maxHeight: number;
    readonly quality: number;
  },
): Effect.fn.Return<ServerExtensionPopupViewer, BrowserExtensionError, Scope.Scope> {
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const popup = popups.get(input.popupId);
  if (
    popup === undefined ||
    popup.closed ||
    popup.threadId !== input.threadId ||
    popup.tabId !== input.tabId
  ) {
    return yield* new BrowserExtensionError({
      reason: "not-found",
      detail: "Extension popup is no longer open.",
    });
  }
  const output = yield* Queue.make<ServerExtensionPopupOutput>({
    capacity: POPUP_OUTPUT_CAPACITY,
    strategy: "dropping",
  });
  if (popup.unattachedTimer !== undefined) {
    clearTimeout(popup.unattachedTimer);
    popup.unattachedTimer = undefined;
  }
  // Claim viewer ownership and register cleanup before awaiting the profile queue so a prior
  // viewer's finalizer cannot reset `attached` and an interrupted attach still expires the popup.
  popup.viewerQueue = output;
  popup.attached = true;

  const quality = clamp(input.quality, 1, 100);
  let capWidth = clamp(input.maxWidth, SERVER_EXTENSION_POPUP_MIN_WIDTH, 1600);
  let capHeight = clamp(input.maxHeight, SERVER_EXTENSION_POPUP_MIN_HEIGHT, 1200);

  const onFrame = (ev: Record<string, unknown>) => {
    if (popup.closed) return;
    const dataStr = typeof ev["data"] === "string" ? ev["data"] : "";
    const frameSessionId = num(ev["sessionId"]);
    const ack = Effect.promise(() =>
      popup.childCdp
        .send("Page.screencastFrameAck", { sessionId: frameSessionId })
        .catch(Function.constVoid),
    );
    if (dataStr.length === 0) {
      void runPromise(ack);
      return;
    }
    const data = Buffer.from(dataStr, "base64");
    if (!Queue.offerUnsafe(output, { _tag: "frame", data, ack })) {
      void runPromise(ack);
    }
  };

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      popup.childCdp.off?.("Page.screencastFrame", onFrame);
      popup.childCdp.removeListener?.("Page.screencastFrame", onFrame);
      if (popup.viewerQueue !== output) return;
      popup.viewerQueue = null;
      popup.attached = false;
      await popup.childCdp.send("Page.stopScreencast").catch(Function.constVoid);
      if (popup.attached || popup.closed) return;
      // Short grace period lets StrictMode double-mounts and brief WS reconnects re-attach;
      // explicit closeExtensionPopup RPC and window.close() still destroy immediately.
      scheduleUnattachedExpiry(popup, SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS);
    }),
  );

  yield* Effect.callback<void>((resume) => {
    let cancelled = false;
    void runForProfile(popup.profileId, async () => {
      if (!cancelled && !popup.closed && popup.viewerQueue === output) {
        onInteraction?.({
          threadId: popup.threadId,
          tabId: popup.tabId,
          profileId: popup.profileId,
        });
      }
    }).then(
      () => resume(Effect.void),
      () => resume(Effect.void),
    );
    return Effect.sync(() => {
      cancelled = true;
    });
  });
  if (popup.closed || popup.viewerQueue !== output) {
    return yield* new BrowserExtensionError({
      reason: "not-found",
      detail: "Extension popup is no longer open.",
    });
  }

  const syncPopupSize = async () => {
    if (popup.closed) return;
    const measured = await measurePopupSize(popup.childCdp);
    if (measured !== null && (measured.width !== popup.width || measured.height !== popup.height)) {
      popup.width = measured.width;
      popup.height = measured.height;
      await popup.childCdp
        .send("Emulation.setDeviceMetricsOverride", {
          width: measured.width,
          height: measured.height,
          deviceScaleFactor: 2,
          mobile: false,
        })
        .catch(Function.constVoid);
      Queue.offerUnsafe(output, {
        _tag: "viewport",
        width: measured.width,
        height: measured.height,
      });
    }
  };

  const startScreencast = async () => {
    if (popup.closed) return;
    await popup.childCdp.send("Page.stopScreencast").catch(Function.constVoid);
    if (popup.closed) return;
    await popup.childCdp
      .send("Page.startScreencast", {
        format: "jpeg",
        quality,
        maxWidth: Math.min(capWidth, popup.width * 2),
        maxHeight: Math.min(capHeight, popup.height * 2),
      })
      .catch(Function.constVoid);
  };

  popup.childCdp.on("Page.screencastFrame", onFrame);
  Queue.offerUnsafe(output, { _tag: "viewport", width: popup.width, height: popup.height });
  yield* Effect.promise(startScreencast);

  const handleInput = async (raw: unknown): Promise<void> => {
    if (popup.closed) return;
    const message = asRecord(raw);
    if (!message) return;
    const modifiers = modifiersOf(message);
    switch (message["type"]) {
      case "mouse": {
        const action = message["action"];
        const type =
          action === "down" ? "mousePressed" : action === "up" ? "mouseReleased" : "mouseMoved";
        const rawBtn = String(message["button"] ?? "none");
        const button =
          rawBtn === "left" || rawBtn === "middle" || rawBtn === "right" ? rawBtn : "none";
        await runForProfile(popup.profileId, async () => {
          if (popup.closed) return;
          if (action === "down" || action === "up") {
            onInteraction?.({
              threadId: popup.threadId,
              tabId: popup.tabId,
              profileId: popup.profileId,
            });
          }
          await popup.childCdp
            .send("Input.dispatchMouseEvent", {
              type,
              x: num(message["x"]),
              y: num(message["y"]),
              button,
              buttons: num(message["buttons"]),
              clickCount: num(message["clickCount"], type === "mouseMoved" ? 0 : 1),
              modifiers,
            })
            .catch(Function.constVoid);
        });
        if (action === "up") void syncPopupSize();
        return;
      }
      case "wheel":
        await runForProfile(popup.profileId, async () => {
          if (popup.closed) return;
          await popup.childCdp
            .send("Input.dispatchMouseEvent", {
              type: "mouseWheel",
              x: num(message["x"]),
              y: num(message["y"]),
              deltaX: num(message["deltaX"]),
              deltaY: num(message["deltaY"]),
              modifiers,
            })
            .catch(Function.constVoid);
        });
        return;
      case "key": {
        const key = typeof message["key"] === "string" ? message["key"] : "";
        const code = typeof message["code"] === "string" ? message["code"] : "";
        const text = typeof message["text"] === "string" ? message["text"] : undefined;
        await runForProfile(popup.profileId, async () => {
          if (popup.closed) return;
          onInteraction?.({
            threadId: popup.threadId,
            tabId: popup.tabId,
            profileId: popup.profileId,
          });
          if (message["action"] === "up") {
            await popup.childCdp
              .send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers })
              .catch(Function.constVoid);
            return;
          }
          await popup.childCdp
            .send("Input.dispatchKeyEvent", {
              type: text ? "keyDown" : "rawKeyDown",
              key,
              code,
              modifiers,
              ...(text ? { text, unmodifiedText: text } : {}),
              ...editingCommand(key, modifiers),
              windowsVirtualKeyCode: num(
                message["keyCode"],
                key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
              ),
            })
            .catch(Function.constVoid);
        });
        if (message["action"] !== "up") void syncPopupSize();
        return;
      }
      case "paste":
        if (typeof message["text"] === "string" && message["text"].length > 0) {
          const text = message["text"];
          await runForProfile(popup.profileId, async () => {
            if (popup.closed) return;
            onInteraction?.({
              threadId: popup.threadId,
              tabId: popup.tabId,
              profileId: popup.profileId,
            });
            await popup.childCdp.send("Input.insertText", { text }).catch(Function.constVoid);
          });
          void syncPopupSize();
        }
        return;
      case "close":
        await destroyPopup(popup);
        return;
    }
  };

  return {
    output,
    input: (raw) => Effect.promise(() => handleInput(raw)),
    setFrameCap: (nextWidth, nextHeight) =>
      Effect.promise(async () => {
        capWidth = clamp(nextWidth, SERVER_EXTENSION_POPUP_MIN_WIDTH, 1600);
        capHeight = clamp(nextHeight, SERVER_EXTENSION_POPUP_MIN_HEIGHT, 1200);
        await startScreencast();
      }),
  };
});
