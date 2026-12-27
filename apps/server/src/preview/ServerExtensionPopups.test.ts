import * as NodeEvents from "node:events";

import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import type { Page } from "playwright-core";

import {
  clampPopupDimensions,
  parseVerifiedExtensionPageUrl,
  SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS,
  SERVER_EXTENSION_POPUP_MAX_HEIGHT,
  SERVER_EXTENSION_POPUP_MAX_WIDTH,
  SERVER_EXTENSION_POPUP_MIN_HEIGHT,
  SERVER_EXTENSION_POPUP_MIN_WIDTH,
  ServerExtensionPopups,
} from "./ServerExtensionPopups.ts";

const VALID_EXT_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const OTHER_EXT_ID = "cjpalhdlnbpafiamejdnhcphjbkeiagm";

function makeFakePopupFixture(
  extensionId = VALID_EXT_ID,
  options?: { readonly openAsFullTab?: boolean },
) {
  const closedTargets: string[] = [];
  const childMethods: string[] = [];
  const childCalls: Array<{ readonly method: string; readonly params?: Record<string, unknown> }> =
    [];
  const childEmitter = new NodeEvents.EventEmitter();
  const childSession = {
    async send(method: string, params?: Record<string, unknown>) {
      childMethods.push(method);
      childCalls.push({ method, ...(params === undefined ? {} : { params }) });
      if (method === "Runtime.evaluate") {
        return { result: { value: { w: 280, h: 180 } } };
      }
      return {};
    },
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      childEmitter.on(event, listener);
    },
    off(event: string, listener: (payload: Record<string, unknown>) => void) {
      childEmitter.off(event, listener);
    },
  };

  let createdTabForAction = false;
  const browserCdpEmitter = new NodeEvents.EventEmitter();
  const browserCdp = Object.assign(browserCdpEmitter, {
    _connection: {
      toImpl: () => ({
        _session: {
          createChildSession: () => childSession,
        },
      }),
    },
    async send(method: string, params?: Record<string, unknown>) {
      if (method === "Target.getTargets") {
        const filter = params?.["filter"] as ReadonlyArray<{ readonly type?: string }> | undefined;
        if (filter?.[0]?.type === "tab") {
          return {
            targetInfos: [
              {
                targetId: "tab-target-1",
                type: "tab",
                url: "http://localhost:18999/",
                browserContextId: "ctx-1",
              },
              ...(createdTabForAction
                ? [
                    {
                      targetId: "tab-target-2",
                      type: "tab",
                      url: `chrome-extension://${extensionId}/vault.html`,
                      browserContextId: "ctx-1",
                    },
                  ]
                : []),
            ],
          };
        }
        return { targetInfos: [] };
      }
      if (method === "Target.setDiscoverTargets") return {};
      if (method === "Extensions.triggerAction") {
        queueMicrotask(() => {
          if (options?.openAsFullTab) {
            createdTabForAction = true;
            browserCdpEmitter.emit("Target.targetCreated", {
              targetInfo: {
                targetId: "tab-page-target-2",
                type: "page",
                url: `chrome-extension://${extensionId}/vault.html`,
                browserContextId: "ctx-1",
              },
            });
            return;
          }
          browserCdpEmitter.emit("Target.targetCreated", {
            targetInfo: {
              targetId: "popup-target-1",
              type: "page",
              url: `chrome-extension://${extensionId}/popup.html`,
              browserContextId: "ctx-1",
            },
          });
        });
        return {};
      }
      if (method === "Target.attachToTarget") {
        return { sessionId: "child-session-1" };
      }
      if (method === "Target.closeTarget") {
        closedTargets.push(String(params?.["targetId"] ?? ""));
        return {};
      }
      return {};
    },
    async detach() {},
  });

  const pageCdp = {
    async send(method: string) {
      if (method === "Target.getTargetInfo") {
        return {
          targetInfo: {
            targetId: "page-target-1",
            type: "page",
            url: "http://localhost:18999/",
            browserContextId: "ctx-1",
          },
        };
      }
      return {};
    },
    async detach() {},
  };

  const page = {
    url: () => "http://localhost:18999/",
    bringToFront: async () => {},
    context: () => ({
      pages: () => [page],
      browser: () => ({
        newBrowserCDPSession: async () => browserCdp,
      }),
      newCDPSession: async () => pageCdp,
    }),
  } as unknown as Page;

  return { page, closedTargets, childMethods, childCalls };
}

describe("ServerExtensionPopups helpers", () => {
  it("clamps popup dimensions within allowed viewport bounds", () => {
    expect(clampPopupDimensions(360, 480)).toEqual({ width: 360, height: 480 });
    expect(clampPopupDimensions(50, 40)).toEqual({
      width: SERVER_EXTENSION_POPUP_MIN_WIDTH,
      height: SERVER_EXTENSION_POPUP_MIN_HEIGHT,
    });
    expect(clampPopupDimensions(2400, 1800)).toEqual({
      width: SERVER_EXTENSION_POPUP_MAX_WIDTH,
      height: SERVER_EXTENSION_POPUP_MAX_HEIGHT,
    });
    expect(clampPopupDimensions(Number.NaN, -10)).toEqual({ width: 380, height: 520 });
  });

  it("only admits verified chrome-extension URLs belonging to enabled extensions without traversal", () => {
    const allowed = new Set([VALID_EXT_ID]);
    expect(
      parseVerifiedExtensionPageUrl(
        `chrome-extension://${VALID_EXT_ID}/options.html#/vault?v=1`,
        allowed,
      ),
    ).toEqual({
      extensionId: VALID_EXT_ID,
      url: `chrome-extension://${VALID_EXT_ID}/options.html#/vault?v=1`,
    });
    expect(
      parseVerifiedExtensionPageUrl(`chrome-extension://${OTHER_EXT_ID}/options.html`, allowed),
    ).toBeNull();
    expect(
      parseVerifiedExtensionPageUrl(`chrome-extension://${VALID_EXT_ID}/../secret.html`, allowed),
    ).toBeNull();
    expect(parseVerifiedExtensionPageUrl("https://example.com/options.html", allowed)).toBeNull();
    expect(parseVerifiedExtensionPageUrl("javascript:alert(1)", allowed)).toBeNull();
  });
});

describe("ServerExtensionPopups viewer lifecycle", () => {
  it.effect(
    "keeps popup alive across brief viewer disconnect so StrictMode or reconnect can re-attach, then destroys after grace expires",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          vi.useFakeTimers();
        }),
        () =>
          Effect.gen(function* () {
            const fixture = makeFakePopupFixture();
            const popups = new ServerExtensionPopups();
            const triggered = yield* Effect.promise(() =>
              popups.triggerAction({
                threadId: "thread-1",
                tabId: "tab-1",
                profileId: "default",
                extensionId: VALID_EXT_ID,
                page: fixture.page,
              }),
            );
            expect(triggered.outcome).toBe("popup");
            if (triggered.outcome !== "popup") return;

            const scope1 = yield* Scope.make();
            const viewer1 = yield* popups
              .attachViewer({
                threadId: "thread-1",
                tabId: "tab-1",
                popupId: triggered.popup.popupId,
                maxWidth: 800,
                maxHeight: 600,
                quality: 80,
              })
              .pipe(Scope.provide(scope1));
            expect(yield* Queue.take(viewer1.output)).toEqual({
              _tag: "viewport",
              width: 280,
              height: 180,
            });

            yield* Scope.close(scope1, Exit.void);
            expect(fixture.closedTargets).toEqual([]);

            yield* Effect.promise(() =>
              vi.advanceTimersByTimeAsync(SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS - 100),
            );
            expect(fixture.closedTargets).toEqual([]);

            const scope2 = yield* Scope.make();
            const viewer2 = yield* popups
              .attachViewer({
                threadId: "thread-1",
                tabId: "tab-1",
                popupId: triggered.popup.popupId,
                maxWidth: 800,
                maxHeight: 600,
                quality: 80,
              })
              .pipe(Scope.provide(scope2));
            expect(yield* Queue.take(viewer2.output)).toEqual({
              _tag: "viewport",
              width: 280,
              height: 180,
            });

            yield* Scope.close(scope2, Exit.void);
            yield* Effect.promise(() =>
              vi.advanceTimersByTimeAsync(SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS),
            );
            expect(fixture.closedTargets).toEqual(["popup-target-1"]);

            const afterGone = yield* Effect.exit(
              Effect.scoped(
                popups.attachViewer({
                  threadId: "thread-1",
                  tabId: "tab-1",
                  popupId: triggered.popup.popupId,
                  maxWidth: 800,
                  maxHeight: 600,
                  quality: 80,
                }),
              ),
            );
            expect(Exit.isFailure(afterGone)).toBe(true);
          }),
        () =>
          Effect.sync(() => {
            vi.useRealTimers();
          }),
      ),
  );

  it.effect(
    "destroys popup immediately on explicit closePopup without waiting for disconnect grace",
    () =>
      Effect.gen(function* () {
        const fixture = makeFakePopupFixture();
        const popups = new ServerExtensionPopups();
        const triggered = yield* Effect.promise(() =>
          popups.triggerAction({
            threadId: "thread-1",
            tabId: "tab-1",
            profileId: "default",
            extensionId: VALID_EXT_ID,
            page: fixture.page,
          }),
        );
        expect(triggered.outcome).toBe("popup");
        if (triggered.outcome !== "popup") return;

        yield* Effect.promise(() =>
          popups.closePopup({
            threadId: "thread-1",
            tabId: "tab-1",
            popupId: triggered.popup.popupId,
          }),
        );
        expect(fixture.closedTargets).toEqual(["popup-target-1"]);
      }),
  );

  it.effect(
    "forwards numeric modifier bitmasks sent by popup stream clients to CDP mouse, wheel, and key events",
    () =>
      Effect.gen(function* () {
        const fixture = makeFakePopupFixture();
        const interactions: Array<{ threadId: string; tabId: string; profileId: string }> = [];
        const popups = new ServerExtensionPopups({
          onInteraction: (ctx) => {
            interactions.push(ctx);
          },
        });
        const triggered = yield* Effect.promise(() =>
          popups.triggerAction({
            threadId: "thread-1",
            tabId: "tab-1",
            profileId: "default",
            extensionId: VALID_EXT_ID,
            page: fixture.page,
          }),
        );
        expect(triggered.outcome).toBe("popup");
        if (triggered.outcome !== "popup") return;

        const viewer = yield* popups.attachViewer({
          threadId: "thread-1",
          tabId: "tab-1",
          popupId: triggered.popup.popupId,
          maxWidth: 800,
          maxHeight: 600,
          quality: 80,
        });
        yield* viewer.input({
          type: "key",
          action: "down",
          key: "Tab",
          code: "Tab",
          keyCode: 9,
          modifiers: 8,
        });
        yield* viewer.input({
          type: "key",
          action: "down",
          key: "a",
          code: "KeyA",
          keyCode: 65,
          modifiers: 4,
        });
        yield* viewer.input({
          type: "key",
          action: "down",
          key: "z",
          code: "KeyZ",
          keyCode: 90,
          modifiers: 4,
        });
        yield* viewer.input({
          type: "key",
          action: "down",
          key: "z",
          code: "KeyZ",
          keyCode: 90,
          modifiers: 12,
        });
        yield* viewer.input({
          type: "mouse",
          action: "down",
          x: 40,
          y: 20,
          button: "left",
          buttons: 1,
          clickCount: 1,
          modifiers: 4,
        });

        const keyDown = fixture.childCalls.find(
          (call) => call.method === "Input.dispatchKeyEvent" && call.params?.["key"] === "Tab",
        );
        expect(keyDown?.params?.["modifiers"]).toBe(8);
        const cmdA = fixture.childCalls.find(
          (call) => call.method === "Input.dispatchKeyEvent" && call.params?.["key"] === "a",
        );
        expect(cmdA?.params?.["commands"]).toEqual(["selectAll"]);
        const cmdZ = fixture.childCalls.find(
          (call) =>
            call.method === "Input.dispatchKeyEvent" &&
            call.params?.["key"] === "z" &&
            call.params?.["modifiers"] === 4,
        );
        expect(cmdZ?.params?.["commands"]).toEqual(["undo"]);
        const cmdShiftZ = fixture.childCalls.find(
          (call) =>
            call.method === "Input.dispatchKeyEvent" &&
            call.params?.["key"] === "z" &&
            call.params?.["modifiers"] === 12,
        );
        expect(cmdShiftZ?.params?.["commands"]).toEqual(["redo"]);
        const mouseDown = fixture.childCalls.find(
          (call) =>
            call.method === "Input.dispatchMouseEvent" && call.params?.["type"] === "mousePressed",
        );
        expect(mouseDown?.params?.["modifiers"]).toBe(4);
        expect(interactions).toHaveLength(6);

        // S5: Popup input and delayed viewer re-attach serialize behind in-flight profile actions.
        const order: Array<string> = [];
        const holdProfile = Promise.withResolvers<void>();
        const activeAction = popups.runForProfile("default", async () => {
          order.push("action-start");
          await holdProfile.promise;
          order.push("action-end");
        });
        const inputFiber = yield* Effect.forkChild(
          viewer.input({
            type: "key",
            action: "down",
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            modifiers: 0,
          }),
        );
        yield* Effect.yieldNow;
        expect(order).toEqual(["action-start"]);
        expect(interactions).toHaveLength(6);
        holdProfile.resolve();
        yield* Effect.promise(() => activeAction);
        yield* Fiber.join(inputFiber);
        expect(order).toEqual(["action-start", "action-end"]);
        expect(interactions).toHaveLength(7);

        // S14: Mouse drag preserves strict press -> move -> release CDP order under queue contention.
        fixture.childCalls.length = 0;
        const holdDrag = Promise.withResolvers<void>();
        const dragBlocker = popups.runForProfile("default", async () => {
          await holdDrag.promise;
        });
        const downFiber = yield* Effect.forkChild(
          viewer.input({
            type: "mouse",
            action: "down",
            x: 10,
            y: 10,
            button: "left",
            buttons: 1,
            clickCount: 1,
            modifiers: 0,
          }),
        );
        const moveFiber = yield* Effect.forkChild(
          viewer.input({
            type: "mouse",
            action: "move",
            x: 50,
            y: 50,
            button: "none",
            buttons: 1,
            clickCount: 0,
            modifiers: 0,
          }),
        );
        const upFiber = yield* Effect.forkChild(
          viewer.input({
            type: "mouse",
            action: "up",
            x: 50,
            y: 50,
            button: "left",
            buttons: 0,
            clickCount: 1,
            modifiers: 0,
          }),
        );
        yield* Effect.yieldNow;
        holdDrag.resolve();
        yield* Effect.promise(() => dragBlocker);
        yield* Fiber.join(downFiber);
        yield* Fiber.join(moveFiber);
        yield* Fiber.join(upFiber);
        const mouseSequence = fixture.childCalls
          .filter((call) => call.method === "Input.dispatchMouseEvent")
          .map((call) => call.params?.["type"]);
        expect(mouseSequence).toEqual(["mousePressed", "mouseMoved", "mouseReleased"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps replacement viewer alive when prior viewer finalizes during profile queue wait and expires popup on interrupted attach",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        }),
        () =>
          Effect.gen(function* () {
            const fixture = makeFakePopupFixture();
            const popups = new ServerExtensionPopups();
            const triggered = yield* Effect.promise(() =>
              popups.triggerAction({
                threadId: "thread-1",
                tabId: "tab-1",
                profileId: "default",
                extensionId: VALID_EXT_ID,
                page: fixture.page,
              }),
            );
            expect(triggered.outcome).toBe("popup");
            if (triggered.outcome !== "popup") return;

            const scope1 = yield* Scope.make();
            yield* popups
              .attachViewer({
                threadId: "thread-1",
                tabId: "tab-1",
                popupId: triggered.popup.popupId,
                maxWidth: 800,
                maxHeight: 600,
                quality: 80,
              })
              .pipe(Scope.provide(scope1));

            // Hold the profile queue while viewer 2 attaches and viewer 1 finalizes.
            const holdQueue = Promise.withResolvers<void>();
            const blocker = popups.runForProfile("default", async () => {
              await holdQueue.promise;
            });
            const scope2 = yield* Scope.make();
            const viewer2Fiber = yield* Effect.forkChild(
              popups
                .attachViewer({
                  threadId: "thread-1",
                  tabId: "tab-1",
                  popupId: triggered.popup.popupId,
                  maxWidth: 800,
                  maxHeight: 600,
                  quality: 80,
                })
                .pipe(Scope.provide(scope2)),
            );
            yield* Effect.yieldNow;
            yield* Scope.close(scope1, Exit.void);
            holdQueue.resolve();
            yield* Effect.promise(() => blocker);
            yield* Fiber.join(viewer2Fiber);

            // Replacement viewer must remain alive past the disconnect grace window.
            yield* Effect.promise(() =>
              vi.advanceTimersByTimeAsync(SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS + 100),
            );
            expect(fixture.closedTargets).toEqual([]);

            // Now interrupt a replacement attach while waiting in the profile queue;
            // its finalizer must still schedule expiry so the popup does not leak.
            const holdInterrupt = Promise.withResolvers<void>();
            const interruptBlocker = popups.runForProfile("default", async () => {
              await holdInterrupt.promise;
            });
            const scope3 = yield* Scope.make();
            const interruptedFiber = yield* Effect.forkChild(
              popups
                .attachViewer({
                  threadId: "thread-1",
                  tabId: "tab-1",
                  popupId: triggered.popup.popupId,
                  maxWidth: 800,
                  maxHeight: 600,
                  quality: 80,
                })
                .pipe(Scope.provide(scope3)),
            );
            yield* Effect.yieldNow;
            yield* Scope.close(scope2, Exit.void);
            yield* Fiber.interrupt(interruptedFiber);
            yield* Scope.close(scope3, Exit.void);
            holdInterrupt.resolve();
            yield* Effect.promise(() => interruptBlocker);
            yield* Effect.promise(() =>
              vi.advanceTimersByTimeAsync(SERVER_EXTENSION_POPUP_DISCONNECT_GRACE_MS + 100),
            );
            expect(fixture.closedTargets).toEqual(["popup-target-1"]);
          }),
        () =>
          Effect.sync(() => {
            vi.useRealTimers();
          }),
      ),
  );

  it.effect(
    "does not capture or close an extension-created full tab opened during triggerAction and serializes onExecute per profile",
    () =>
      Effect.gen(function* () {
        const fixture = makeFakePopupFixture(VALID_EXT_ID, { openAsFullTab: true });
        const popups = new ServerExtensionPopups();
        const order: Array<string> = [];
        const firstGate = Promise.withResolvers<void>();
        const origBringToFront = fixture.page.bringToFront;
        let firstCall = true;
        fixture.page.bringToFront = vi.fn(async () => {
          if (firstCall) {
            firstCall = false;
            await firstGate.promise;
          }
          return origBringToFront?.();
        });

        const first = popups.triggerAction({
          threadId: "thread-1",
          tabId: "tab-1",
          profileId: "work",
          extensionId: VALID_EXT_ID,
          page: fixture.page,
          onExecute: () => {
            order.push("first");
          },
        });
        const secondOptions = popups.runForProfile("work", async () => {
          order.push("options");
        });
        const third = popups.triggerAction({
          threadId: "thread-2",
          tabId: "tab-2",
          profileId: "work",
          extensionId: VALID_EXT_ID,
          page: fixture.page,
          onExecute: () => {
            order.push("third");
          },
        });
        yield* Effect.promise(() => Promise.resolve());
        expect(order).toEqual(["first"]);
        firstGate.resolve();
        const [firstResult, , thirdResult] = yield* Effect.promise(() =>
          Promise.all([first, secondOptions, third]),
        );
        expect(firstResult).toEqual({ outcome: "clicked" });
        expect(thirdResult).toEqual({ outcome: "clicked" });
        expect(order).toEqual(["first", "options", "third"]);
        expect(fixture.closedTargets).toEqual([]);
      }),
  );
});
