import { RegistryContext } from "@effect/atom-react";
import {
  type EnvironmentConnectionPhase,
  PrimaryConnectionTarget,
} from "@cocode/client-runtime/connection";
import {
  AssetAttachmentNotFoundError,
  type AssetCreateUrlResult,
  AssetSigningKeyLoadError,
} from "@cocode/contracts/assets";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@cocode/contracts/auth";
import { CommandId, EnvironmentId, ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@cocode/contracts/orchestrationV2";
import type { ThreadAttachmentInUseReason } from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import { assetEnvironment } from "../../state/assets";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import type { MediaActionSource } from "../media/MediaActions";
import { PortalContainerContext } from "../ui/portal-container";
import { toastManager } from "../ui/toast";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { type StoredAttachment, storedAttachmentItem } from "./ExpandedImagePreview";
import { ZoomableImage } from "./ZoomableImage";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const OPEN_THREAD = ThreadId.make("open-thread");
const AGENT_THREAD = ThreadId.make("agent-thread");

function picture(color: string, width = 64, height = 64): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Expected a 2d canvas context");
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.toDataURL("image/png");
}

const storedPicture = (
  name: string,
  fields: Partial<StoredAttachment["entry"]> = {},
): StoredAttachment => ({
  environmentId: ENVIRONMENT_ID,
  detail: `Browser screenshot by web-check, ${name}`,
  entry: {
    key: `tool-image:0:${name}`,
    kind: "image",
    maker: "agent",
    name,
    mimeType: "image/png",
    sizeBytes: 70,
    asset: {
      _tag: "tool-output-image",
      threadId: AGENT_THREAD,
      itemId: TurnItemId.make(name),
      index: 0,
    },
    threadId: AGENT_THREAD,
    runId: null,
    record: { _tag: "turn-item", itemId: TurnItemId.make(name) },
    createdAt: DateTime.makeUnsafe("2026-12-24T14:02:00.000Z"),
    reverted: false,
    ...fields,
  },
});

type AssetResult = AsyncResult.AsyncResult<AssetCreateUrlResult, Error>;
const signed = (name: string, fields: Partial<AssetCreateUrlResult> = {}) =>
  AsyncResult.success<AssetCreateUrlResult, Error>({
    relativeUrl: `/api/assets/signed/${name}`,
    expiresAt: 4_070_908_800_000,
    ...fields,
  });
const refused = AsyncResult.fail<Error, AssetCreateUrlResult>(
  new AssetAttachmentNotFoundError({ resource: { _tag: "attachment", attachmentId: "gone" } }),
);

const notReadable = AsyncResult.fail<Error, AssetCreateUrlResult>(
  new AssetSigningKeyLoadError({
    resource: { _tag: "attachment", attachmentId: "locked" },
    cause: "broken",
  }),
);

interface ConnectedEnvironment {
  readonly canOperate?: boolean;
  readonly original?: Atom.Atom<AssetResult>;
  readonly originals?: Readonly<Record<string, Atom.Atom<AssetResult>>>;
  readonly preview?: Atom.Atom<AssetResult>;
}

function connectEnvironment({
  canOperate = true,
  original = Atom.make<AssetResult>(signed("original.png")),
  originals = {},
  preview = Atom.make<AssetResult>(signed("preview.png")),
}: ConnectedEnvironment = {}): Disposable {
  using spies = new DisposableStack();
  const origin = window.location.origin;
  spies.use(
    vi
      .spyOn(environmentPresentations, "connectionPhaseAtom")
      .mockReturnValue(Atom.make<EnvironmentConnectionPhase | undefined>("connected")),
  );
  spies.use(
    vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(
      Atom.make(
        AsyncResult.success<AuthSessionState>({
          authenticated: true,
          auth: {
            policy: "loopback-browser",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "cocode_session",
          },
          scopes: canOperate
            ? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope]
            : [AuthOrchestrationReadScope],
        }),
      ),
    ),
  );
  spies.use(
    vi.spyOn(environmentSession, "preparedConnectionValueAtom").mockReturnValue(
      Atom.make(
        Option.some({
          environmentId: ENVIRONMENT_ID,
          label: "Studio",
          httpBaseUrl: origin,
          socketUrl: origin.replace(/^http/, "ws"),
          httpAuthorization: null,
          target: new PrimaryConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "Studio",
            httpBaseUrl: origin,
            wsBaseUrl: origin.replace(/^http/, "ws"),
          }),
        }),
      ),
    ),
  );
  spies.use(
    vi
      .spyOn(assetEnvironment, "createUrl")
      .mockImplementation(({ input: { resource } }) =>
        resource._tag === "thread-attachment-preview"
          ? preview
          : (resource._tag === "tool-output-image" && originals[resource.itemId]) || original,
      ),
  );
  return spies.move();
}

async function serveAssets(
  pictures: Readonly<Record<string, string>> = {
    "original.png": picture("#ffffff"),
    "preview.png": picture("#ffffff"),
  },
): Promise<AsyncDisposable> {
  const session = cdp();
  const answer = ({ requestId, request }: { requestId: string; request: { url: string } }) => {
    const name = request.url.split("/").at(-1) ?? "";
    void session.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: "image/png" }],
      body: pictures[name]?.split(",")[1] ?? "",
    });
  };
  session.on("Fetch.requestPaused", answer);
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/assets/signed/*" }] });
  return {
    [Symbol.asyncDispose]: async () => {
      session.off("Fetch.requestPaused", answer);
      await session.send("Fetch.disable");
    },
  };
}

const buttonNames = () =>
  page
    .getByRole("dialog")
    .getByRole("button")
    .elements()
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);

async function hasMarks(whitePicture: File): Promise<boolean> {
  const bitmap = await createImageBitmap(whitePicture);
  using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
  if (!context) throw new Error("Expected a 2d canvas context");
  context.drawImage(bitmap, 0, 0);
  return context
    .getImageData(0, 0, bitmap.width, bitmap.height)
    .data.some((channel) => channel < 200);
}

async function drawStroke() {
  const overlay = page.getByRole("img", { name: /^Draw on / });
  await expect.element(overlay).toBeVisible();
  const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const box = overlay.element().getBoundingClientRect();
  for (const [type, x] of [
    ["mousePressed", 10],
    ["mouseMoved", 45],
    ["mouseReleased", 45],
  ] as const) {
    await cdp().send("Input.dispatchMouseEvent", {
      type,
      x: frame.left + box.left + x,
      y: frame.top + box.top + 20,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  }
  await vi.waitFor(() =>
    expect(overlay.element().querySelectorAll(":scope > path")).toHaveLength(1),
  );
}

describe("ExpandedImageDialog", () => {
  it("cancels unfinished images when advancing and closing the gallery", async () => {
    const session = cdp();
    // Await the CDP events themselves: on a busy runner they arrive later than waitFor's 1s.
    const requests = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    let requestCount = 0;
    const sent = (event: { requestId: string; request: { url: string } }) => {
      if (event.request.url.includes("/__test-pending/")) {
        requests[requestCount++]?.resolve(event.requestId);
      }
    };
    const cancellations = new Map<string, PromiseWithResolvers<void>>();
    const cancellation = (requestId: string) => {
      const pending = cancellations.get(requestId) ?? Promise.withResolvers<void>();
      cancellations.set(requestId, pending);
      return pending;
    };
    const failed = (event: { requestId: string; canceled?: boolean }) => {
      if (event.canceled) cancellation(event.requestId).resolve();
    };
    session.on("Network.requestWillBeSent", sent);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      const first = { src: "/__test-pending/gallery-one.png", name: "one.png" };
      const images = [first, { src: "/__test-pending/gallery-two.png", name: "two.png" }];
      // A discarded render must not keep the first slide's request alive.
      const Pending = lazy(() => Promise.withResolvers<never>().promise);
      await using screen = await render(
        <Suspense fallback={null}>
          <ZoomableImage {...first} onError={vi.fn()} />
          <Pending />
        </Suspense>,
        // The gallery handles slide navigation without reading or changing the route.
        { router: false },
      );
      await screen.rerender(
        <ExpandedImageDialog preview={{ images, index: 0 }} onClose={vi.fn()} />,
      );
      const firstRequest = await requests[0]!.promise;
      expect(requestCount).toBe(1);
      await userEvent.click(page.getByRole("button", { name: "Next media" }));
      await cancellation(firstRequest).promise;
      const secondRequest = await requests[1]!.promise;
      await screen.unmount();
      await cancellation(secondRequest).promise;
      expect(requestCount).toBe(2);
    } finally {
      session.off("Network.requestWillBeSent", sent);
      session.off("Network.loadingFailed", failed);
      await session.send("Network.disable");
    }
  });

  it("[control:sync-fix-53795] disables Draw on image when the image fails to load", async () => {
    const file = new File(["not an image"], "shot.png", { type: "image/png" });
    const edit = { file, name: "shot.png", mimeType: "image/png", save: vi.fn() };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            { src: "data:image/png;base64,AAAA", name: "shot.png", mimeType: "image/png", edit },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      { router: false },
    );

    await expect.element(screen.getByText(/could not be loaded|Image unavailable/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Draw on image" })).toBeDisabled();
  });

  it("Enter saves after using the canvas following a toolbar click", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async (yOffset: number) => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + yOffset);
      await mouse("mouseMoved", box.left + 40, box.top + yOffset);
      await mouse("mouseReleased", box.left + 40, box.top + yOffset);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    const done = screen.getByRole("button", { name: "Done" });

    for (const yOffset of [12, 36]) await drawStroke(yOffset);

    await userEvent.click(erase);
    await expect.element(erase).toHaveFocus();
    const box = overlay.element().getBoundingClientRect();
    await mouse("mousePressed", box.left + 25, box.top + 36);
    await mouse("mouseReleased", box.left + 25, box.top + 36);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(done).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(done).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toHaveFocus();
  });

  it("undoes and switches tools on non-Latin layouts and keeps Dvorak mappings", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async () => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + 20);
      await mouse("mouseMoved", box.left + 45, box.top + 20);
      await mouse("mouseReleased", box.left + 45, box.top + 20);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const modMask = isMacPlatform(navigator.platform) ? 4 : 2;
    const press = async (key: string, code: string, vk: number, modifiers: number) => {
      await act(async () => {
        await cdp().send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key,
          code,
          modifiers,
          windowsVirtualKeyCode: vk,
        });
        await cdp().send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code,
          modifiers,
          windowsVirtualKeyCode: vk,
        });
      });
    };

    // Russian, Russian CapsLock and Greek layouts report a localized key with physical code KeyZ.
    for (const key of ["я", "Я", "ζ"]) {
      await drawStroke();
      await press(key, "KeyZ", 90, modMask);
      await vi.waitFor(() => expect(strokeCount()).toBe(0));
    }

    // On Dvorak physical KeyZ types ";", so it must not undo; physical Slash types "z" and does.
    await drawStroke();
    await press(";", "KeyZ", 186, modMask);
    expect(strokeCount()).toBe(1);
    await press("z", "Slash", 90, modMask);
    await vi.waitFor(() => expect(strokeCount()).toBe(0));

    // Tool letters follow the layout the same way: Russian types "у" on physical KeyE.
    await press("у", "KeyE", 69, 0);
    await expect
      .element(screen.getByRole("button", { name: "Erase a stroke (E)" }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("picking a color swatch while typing a text label recolors the preview and saved image", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a 2d canvas context");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    let savedFile: File | null = null;
    const save = vi.fn(async (saved: File) => {
      savedFile = saved;
      return { src, file: saved };
    });
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src,
              name: "shot.png",
              mimeType: "image/png",
              edit: { file, name: "shot.png", mimeType: "image/png", save },
            },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a text label (T)" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const box = overlay.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });

    const input = screen.getByRole("textbox", { name: "Text label" });
    await userEvent.type(input, "Bug");
    await userEvent.click(screen.getByRole("radio", { name: "Red" }));
    await userEvent.type(input, " here");
    await vi.waitFor(() => {
      const label = overlay.element().querySelector("text");
      expect(label?.textContent).toBe("Bug here");
      expect(label?.getAttribute("fill")).toBe("#ef4444");
      expect(label?.getAttribute("stroke")).toBe("rgba(0,0,0,0.6)");
    });

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    if (!savedFile) throw new Error("Expected flattened image file");

    const bitmap = await createImageBitmap(savedFile);
    using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
    const decoded = document.createElement("canvas");
    decoded.width = bitmap.width;
    decoded.height = bitmap.height;
    const decodedContext = decoded.getContext("2d");
    if (!decodedContext) throw new Error("Expected a 2d canvas context");
    decodedContext.drawImage(bitmap, 0, 0);
    const { data } = decodedContext.getImageData(0, 0, decoded.width, decoded.height);
    let redPixels = 0;
    let bluePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]!;
      const g = data[index + 1]!;
      const b = data[index + 2]!;
      if (r > 180 && g < 120 && b < 120) redPixels += 1;
      else if (b > 150 && r < 120) bluePixels += 1;
    }
    expect(redPixels).toBeGreaterThan(0);
    expect(bluePixels).toBe(0);
  });

  it("handles image annotation keyboard shortcuts in a thread pop-out", async () => {
    const popoutWindow = window.open("about:blank", "", "popup,width=640,height=480");
    if (popoutWindow === null) throw new Error("expected pop-out window to open");
    using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };

    await using _screen = await render(
      createPortal(
        <OwnerWindowContext value={popoutWindow}>
          <PortalContainerContext value={popoutWindow.document.body}>
            <ExpandedImageDialog
              preview={{
                images: [{ src, name: "shot.png", mimeType: "image/png", edit }],
                index: 0,
              }}
              onClose={vi.fn()}
            />
          </PortalContainerContext>
        </OwnerWindowContext>,
        popoutWindow.document.body,
      ),
      // The dialog renders no links and reads no route.
      { router: false },
    );

    const drawButton = await vi.waitFor(() => {
      const button = popoutWindow.document.querySelector<HTMLButtonElement>(
        'button[aria-label="Draw on image"]:not(:disabled)',
      );
      if (button === null) throw new Error("waiting for enabled Draw on image button");
      return button;
    });
    await act(async () => {
      drawButton.click();
    });

    const overlay = await vi.waitFor(() => {
      const svg = popoutWindow.document.querySelector<SVGSVGElement>(
        'svg[aria-label="Draw on shot.png"]',
      );
      if (svg === null) throw new Error("waiting for annotation overlay");
      return svg;
    });

    const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
    const PopoutPointerEvent = (popoutWindow as typeof window).PointerEvent;
    const press = (key: string, init: KeyboardEventInit = {}) =>
      act(async () => {
        (popoutWindow.document.activeElement ?? popoutWindow.document.body).dispatchEvent(
          new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
        );
      });

    // Tool shortcut `t` switches to Text tool in the pop-out.
    const textTool = popoutWindow.document.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a text label (T)"]',
    );
    if (textTool === null) throw new Error("expected Text tool button");
    expect(textTool.getAttribute("aria-pressed")).toBe("false");
    await press("t");
    expect(textTool.getAttribute("aria-pressed")).toBe("true");

    // Clicking the canvas opens the text label input; Escape cancels only the label.
    const box = overlay.getBoundingClientRect();
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const labelInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (labelInput === null) throw new Error("expected text label input");
    await press("Escape");
    expect(popoutWindow.document.querySelector('input[aria-label="Text label"]')).toBeNull();
    expect(
      popoutWindow.document.querySelector('svg[aria-label="Draw on shot.png"]'),
    ).not.toBeNull();

    // Committing a text label and pressing Mod+Z undoes it in the pop-out.
    const setInputValue = Object.getOwnPropertyDescriptor(
      (popoutWindow as typeof window).HTMLInputElement.prototype,
      "value",
    )?.set;
    if (!setInputValue) throw new Error("expected pop-out HTMLInputElement value setter");
    const PopoutEvent = (popoutWindow as typeof window).Event;
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 2,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const secondInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (secondInput === null) throw new Error("expected second text label input");
    await act(async () => {
      setInputValue.call(secondInput, "Note");
      secondInput.dispatchEvent(new PopoutEvent("input", { bubbles: true }));
    });
    await press("Enter");
    expect(overlay.querySelector("text")?.textContent).toBe("Note");

    const modKey = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    await press("z", modKey);
    expect(overlay.querySelector("text")).toBeNull();
  });

  it("sends a marked copy of a sent picture to the chat and keeps the picture", async () => {
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const src = picture("#ffffff");
    const name = "Fig 1. Revenue by month";
    const chart: MediaActionSource = {
      kind: "image",
      name,
      src,
      reference: { kind: "file", path: "/repo/out/chart.png" },
    };
    const copies: File[] = [];
    let takesFiles = false;
    const onClose = vi.fn();
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name, actionsSource: chart }], index: 0 }}
        onClose={onClose}
        actions={{
          currentThreadId: OPEN_THREAD,
          canDrawOnCopy: true,
          addToChat: async (readFile) => {
            copies.push(await readFile());
            return takesFiles;
          },
        }}
      />,
      { router: false },
    );
    expect(buttonNames()).toEqual(["Draw on image", "Add to chat", "Close image preview"]);

    await userEvent.click(page.getByRole("button", { name: "Draw on image" }));
    await drawStroke();
    await userEvent.click(page.getByRole("button", { name: "Add to chat" }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The picture was not added to the chat. Try again or cancel.");
    const drawing = page.getByRole("img", { name: `Draw on ${name}` });
    await expect.element(drawing).toBeVisible();

    takesFiles = true;
    await userEvent.click(page.getByRole("button", { name: "Add to chat" }));
    const draw = page.getByRole("button", { name: "Draw on image" });
    await expect.element(draw).toHaveFocus();
    expect(copies.map(({ name, type }) => [name, type])).toEqual([
      ["chart.png", "image/png"],
      ["chart.png", "image/png"],
    ]);
    expect(await Promise.all(copies.map(hasMarks))).toEqual([true, true]);
    await expect.element(page.getByRole("img", { name, exact: true })).toHaveAttribute("src", src);

    await userEvent.keyboard("{Enter}");
    await expect.element(drawing).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await drawStroke();
    expect(copies).toHaveLength(2);
    await userEvent.keyboard("{Escape}");
    await expect.element(draw).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    const hideTooltip = "{Escape}";
    const closeViewer = "{Escape}";
    await userEvent.keyboard(hideTooltip + closeViewer);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("shows the next picture after a delete and closes after the only one", async () => {
    using _environment = connectEnvironment();
    await using _assets = await serveAssets();
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const accepted = Effect.succeed({ sequence: 1 });
    const refusal = (attachmentsInUseReason: ThreadAttachmentInUseReason) =>
      Effect.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: CommandId.make("refused"),
          commandType: "thread.attachments.remove",
          message: "Refused",
          attachmentsInUse: ["tool-image:0:two"],
          attachmentsInUseReason,
        }),
      );
    using remove = vi
      .spyOn(threadEnvironment.removeAttachments, "run")
      .mockReturnValueOnce(refusal("agent-running"))
      .mockReturnValueOnce(refusal("message-not-sent"))
      .mockReturnValue(accepted);
    const opener = document.createElement("button");
    document.body.append(opener);
    using _opener = { [Symbol.dispose]: () => opener.remove() };
    opener.focus();
    const onClose = vi.fn();
    const images = ["one", "two", "three"].map((name) => storedAttachmentItem(storedPicture(name)));
    await using _screen = await render(
      <ExpandedImageDialog preview={{ images, index: 1 }} onClose={onClose} />,
      { router: false },
    );
    const shownName = (name: string) =>
      expect.element(page.getByRole("dialog").getByText(name, { exact: true })).toBeVisible();
    const deletePicture = async (name: string, confirmed = true) => {
      await userEvent.click(page.getByRole("button", { name: "Delete" }));
      const question = page.getByRole("alertdialog", { name: `Delete "${name}"?` });
      await expect.element(question).toBeVisible();
      if (confirmed) await userEvent.click(question.getByRole("button", { name: "Delete" }));
      else await userEvent.keyboard("{Escape}");
      await expect.element(question).not.toBeInTheDocument();
    };

    await shownName("two (2/3)");
    await deletePicture("two", false);
    expect({ closed: onClose.mock.calls.length, removed: remove.mock.calls.length }).toEqual({
      closed: 0,
      removed: 0,
    });
    for (const reason of [
      "An agent is using this now. Try again when it finishes.",
      "This message did not reach the agent yet. Continue it or send it again first.",
    ]) {
      await deletePicture("two");
      await vi.waitFor(() => expect(toast.mock.lastCall?.[0].title).toBe(reason));
    }
    await shownName("two (2/3)");
    await deletePicture("two");
    await shownName("three (2/2)");
    await deletePicture("three");
    await shownName("one");
    expect(onClose).not.toHaveBeenCalled();
    await deletePicture("one");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(opener);
    expect(remove.mock.calls.map(([, { input }]) => input)).toEqual(
      ["two", "two", "two", "three", "one"].map((name) => ({
        threadId: AGENT_THREAD,
        keys: [`tool-image:0:${name}`],
      })),
    );
  });

  it("cannot draw on a picture while its delete runs", async () => {
    using _environment = connectEnvironment();
    await using _assets = await serveAssets();
    const answer = Deferred.makeUnsafe<{ readonly sequence: number }>();
    using _remove = vi
      .spyOn(threadEnvironment.removeAttachments, "run")
      .mockReturnValue(Deferred.await(answer));
    const images = ["one", "two"].map((name) => storedAttachmentItem(storedPicture(name)));
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{ images, index: 0 }}
        onClose={vi.fn()}
        actions={{ currentThreadId: OPEN_THREAD, canDrawOnCopy: true, addToChat: async () => true }}
      />,
      { router: false },
    );
    const draw = page.getByRole("button", { name: "Draw on image" });
    await expect.element(draw).toBeEnabled();
    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    await userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Delete" }));
    await expect.element(draw).toBeDisabled();
    await act(() => Deferred.doneUnsafe(answer, Effect.succeed({ sequence: 1 })));
    await expect.element(page.getByRole("dialog").getByText("two", { exact: true })).toBeVisible();
    await expect.element(draw).toBeEnabled();
  });

  it("keeps a drawing while the session cannot add to the chat", async () => {
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const src = picture("#ffffff");
    const copies: File[] = [];
    const viewer = (canAdd: boolean) => (
      <ExpandedImageDialog
        preview={preview}
        onClose={onClose}
        actions={{
          currentThreadId: OPEN_THREAD,
          canDrawOnCopy: true,
          ...(canAdd ? { addToChat: async (readFile) => copies.push(await readFile()) > 0 } : {}),
        }}
      />
    );
    const onClose = vi.fn();
    const preview = { images: [{ src, name: "Orders" }], index: 0 };
    await using screen = await render(viewer(true), { router: false });
    await userEvent.click(page.getByRole("button", { name: "Draw on image" }));
    await drawStroke();
    await screen.rerender(viewer(false));
    await expect.element(page.getByRole("img", { name: "Draw on Orders" })).toBeVisible();
    await screen.rerender(viewer(true));
    await userEvent.click(page.getByRole("button", { name: "Add to chat" }));

    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await Promise.all(copies.map(hasMarks))).toEqual([true]);
  });

  it("keeps the marks when the link of the drawn picture goes", async () => {
    const link = Atom.make<AssetResult>(signed("original.png"));
    const registry = AtomRegistry.make();
    const preview = Atom.make<AssetResult>(signed("preview.png", { fileRevision: "1" }));
    using _environment = connectEnvironment({ original: link, preview });
    await using _assets = await serveAssets();
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const copies: File[] = [];
    await using _screen = await render(
      <RegistryContext value={registry}>
        <ExpandedImageDialog
          preview={{ images: [storedAttachmentItem(storedPicture("one"))], index: 0 }}
          onClose={vi.fn()}
          actions={{
            currentThreadId: OPEN_THREAD,
            canDrawOnCopy: true,
            addToChat: async (readFile) => copies.push(await readFile()) > 0,
          }}
        />
      </RegistryContext>,
      { router: false },
    );
    const draw = page.getByRole("button", { name: "Draw on image" });
    await expect.element(draw).toBeEnabled();
    await userEvent.click(draw);
    await drawStroke();
    await act(() => registry.set(link, notReadable));
    await expect.element(page.getByRole("img", { name: /^Draw on / })).toBeVisible();
    await act(() => registry.set(link, signed("original.png")));
    await userEvent.click(page.getByRole("button", { name: "Add to chat" }));

    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await Promise.all(copies.map(hasMarks))).toEqual([true]);
  });

  it("keeps the marks when the link of an earlier picture fails late", async () => {
    const { relativeUrl, expiresAt } = signed("broken.png").value;
    const secondLink = Deferred.makeUnsafe<AssetCreateUrlResult, Error>();
    let links = 0;
    const one = Atom.make(
      Effect.suspend(() => {
        links += 1;
        return links === 1
          ? Effect.succeed<AssetCreateUrlResult>({ relativeUrl, expiresAt })
          : Deferred.await(secondLink);
      }),
    );
    using _toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    using _environment = connectEnvironment({ originals: { one } });
    await using _assets = await serveAssets();
    const copies: File[] = [];
    const images = ["one", "two"].map((name) => storedAttachmentItem(storedPicture(name)));
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{ images, index: 0 }}
        onClose={vi.fn()}
        actions={{
          currentThreadId: OPEN_THREAD,
          canDrawOnCopy: true,
          addToChat: async (readFile) => copies.push(await readFile()) > 0,
        }}
      />,
      { router: false },
    );
    await vi.waitFor(() => expect(links).toBe(2));
    await userEvent.click(page.getByRole("button", { name: "Next media" }));
    await userEvent.click(page.getByRole("button", { name: "Draw on image" }));
    await drawStroke();
    await act(() => Deferred.doneUnsafe(secondLink, Effect.failCause(refused.cause)));
    await userEvent.click(page.getByRole("button", { name: "Add to chat" }));
    await vi.waitFor(() => expect(copies).toHaveLength(1));
    expect(await Promise.all(copies.map(hasMarks))).toEqual([true]);
  });

  it.each([
    { file: "exists", fileRevision: "rev-1", note: "This image could not be loaded.", saves: true },
    {
      file: "cannot be read",
      original: notReadable,
      fileRevision: "rev-1",
      note: "This image could not be loaded.",
      saves: true,
    },
    { file: "is gone", note: "The file is no longer on the disk", saves: false },
  ])("tells why the original does not show when its file $file", async (row) => {
    const { original = signed("broken.png"), fileRevision, note, saves } = row;
    using _environment = connectEnvironment({
      original: Atom.make<AssetResult>(original),
      preview: Atom.make<AssetResult>(signed("preview.png", fileRevision ? { fileRevision } : {})),
    });
    await using _assets = await serveAssets();
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{ images: [storedAttachmentItem(storedPicture("/orders"))], index: 0 }}
        onClose={vi.fn()}
        actions={{ currentThreadId: OPEN_THREAD, canDrawOnCopy: true, addToChat: async () => true }}
      />,
      { router: false },
    );
    await expect.element(page.getByRole("status")).toHaveTextContent(note);
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Save image" }))
      .toHaveAttribute("aria-disabled", String(!saves));
  });

  it("never deletes the file that a reply shows from the disk", async () => {
    using _environment = connectEnvironment();
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    using remove = vi.spyOn(threadEnvironment.removeAttachments, "run");
    const shown = storedPicture("chart.png", {
      key: "shown-image:0011:reply",
      asset: { _tag: "media-file", threadId: AGENT_THREAD, path: "/tmp/chart.png" },
    });
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{ images: [storedAttachmentItem(shown)], index: 0 }}
        onClose={vi.fn()}
      />,
      { router: false },
    );
    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    expect(toast.mock.calls.map(([{ title }]) => title)).toEqual([
      "This file is on your disk. CoCode does not delete it.",
    ]);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([
    {
      session: "a session that can send",
      canOperate: true,
      sends: true,
      names: ["Open thread", "Draw on image", "Save image", "Delete", "Add to chat"],
    },
    {
      session: "a session that looks at a GIF, which can be animated",
      canOperate: true,
      sends: true,
      mimeType: "image/gif",
      names: ["Open thread", "Save image", "Delete", "Add to chat"],
    },
    {
      session: "a provider subagent thread",
      canOperate: true,
      sends: false,
      names: ["Open thread", "Save image", "Delete"],
    },
    {
      session: "a read-only session",
      canOperate: false,
      sends: false,
      names: ["Open thread", "Save image"],
    },
  ])("offers the actions of $session", async ({ canOperate, sends, mimeType, names }) => {
    using _environment = connectEnvironment({ canOperate });
    await using _assets = await serveAssets();
    const openThread = vi.fn();
    const onClose = vi.fn();
    await using _screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [storedAttachmentItem(storedPicture("/orders", mimeType ? { mimeType } : {}))],
          index: 0,
        }}
        onClose={onClose}
        actions={{
          currentThreadId: OPEN_THREAD,
          canDrawOnCopy: true,
          openThread,
          ...(sends ? { addToChat: async () => true } : {}),
        }}
      />,
      { router: false },
    );
    expect(buttonNames()).toEqual([...names, "Close image preview"]);
    await userEvent.click(page.getByRole("button", { name: "Open thread" }));
    expect(openThread).toHaveBeenCalledExactlyOnceWith(AGENT_THREAD);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows the preview until the original loads, and alone when the original is gone", async () => {
    const small = `${window.location.origin}/api/assets/signed/orders-small.png`;
    const large = `${window.location.origin}/api/assets/signed/orders.png`;
    await using _assets = await serveAssets({
      "orders-small.png": picture("#22c55e", 40, 30),
      "orders.png": picture("#22c55e", 200, 150),
    });
    const original = Atom.make<AssetResult>(AsyncResult.initial<AssetCreateUrlResult, Error>(true));
    const preview = Atom.make<AssetResult>(
      signed("orders-small.png", { imageDimensions: { width: 200, height: 150 } }),
    );
    using _environment = connectEnvironment({ original, preview });
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using _screen = await render(
      <RegistryContext value={registry}>
        <ExpandedImageDialog
          preview={{ images: [storedAttachmentItem(storedPicture("/orders"))], index: 0 }}
          onClose={vi.fn()}
          actions={{
            currentThreadId: OPEN_THREAD,
            canDrawOnCopy: true,
            addToChat: async () => true,
          }}
        />
      </RegistryContext>,
      { router: false },
    );
    const image = page.getByRole("img", { name: "/orders", exact: true });
    const frame = () => {
      const element = image.element();
      return {
        width: element.clientWidth,
        src: element.getAttribute("src"),
        placeholder: getComputedStyle(element).backgroundImage !== "none",
      };
    };
    expect(frame()).toEqual({ width: 200, src: null, placeholder: true });

    await act(() => registry.set(original, signed("orders.png")));
    await vi.waitFor(() => expect(frame()).toEqual({ width: 200, src: large, placeholder: false }));

    await userEvent.click(page.getByRole("button", { name: "Draw on image" }));
    await drawStroke();
    await act(() => registry.set(original, refused));
    await expect.element(page.getByText("The file is no longer on the disk")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Cancel drawing" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(frame()).toEqual({ width: 40, src: small, placeholder: false }));
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Add to chat" }))
      .toHaveAttribute("aria-disabled", "true");

    await act(() => registry.set(preview, refused));
    await expect.element(image).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The file is no longer on the disk");
  });
});
