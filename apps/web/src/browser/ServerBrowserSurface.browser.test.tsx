import "~/index.css";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { EnvironmentId } from "@cocode/contracts";
import type {
  PreviewStreamControl,
  PreviewStreamEvents,
  PreviewStreamInput,
} from "@cocode/client-runtime/preview/server-browser-stream";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn<(target: unknown, handlers: PreviewStreamEvents) => unknown>(),
  setFrameCap: vi.fn<(width: number, height: number) => boolean>(),
  setPaused: vi.fn<(paused: boolean) => void>(),
  stopClient: vi.fn<() => void>(),
  sent: [] as PreviewStreamInput[],
  access: { url: "ws://preview.test", token: "test" },
  painted: null as (() => void) | null,
}));

vi.mock(import("@cocode/client-runtime/preview/server-browser-stream"), async (original) => ({
  ...(await original()),
  createPreviewStreamClient: mocks.createClient as never,
  createPreviewFramePainter: (_canvas, onPainted) => {
    mocks.painted = onPainted ?? null;
    return { paint: () => undefined, stop: () => undefined };
  },
}));

vi.mock(import("~/state/previewStream"), async (original) => ({
  ...(await original()),
  usePreviewStreamAccess: () => mocks.access as never,
}));

import { ServerBrowserSurface } from "./ServerBrowserSurface";

function setup() {
  mocks.sent.length = 0;
  mocks.painted = null;
  mocks.setFrameCap.mockReset().mockReturnValue(true);
  mocks.setPaused.mockReset();
  mocks.stopClient.mockReset();
  mocks.createClient.mockReset().mockImplementation(() => ({
    send: (input: PreviewStreamInput) => mocks.sent.push(input),
    setFrameCap: mocks.setFrameCap,
    setPaused: mocks.setPaused,
    stop: mocks.stopClient,
  }));
}

async function renderSurface(controller: PreviewStreamControl["controller"]) {
  const container = document.createElement("div");
  container.style.cssText = "width: 400px; height: 300px; display: flex;";
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment-copy")}
        threadId="thread-copy"
        tabId="tab-copy"
        visible
        followSize={false}
        className="flex-1"
      />,
      { container },
    ),
  );
  await vi.waitFor(() => expect(mocks.createClient).toHaveBeenCalled());
  const handlers = mocks.createClient.mock.calls.at(-1)![1];
  await act(() =>
    handlers.onControl?.({ canOperate: true, controller, generation: 1, dialog: null }),
  );
  mocks.sent.length = 0;
  const input = container.querySelector("textarea")!;
  const canvas = container.querySelector("canvas")!;
  stack.move();
  return { screen, input, canvas };
}

const keys = () => mocks.sent.filter((input) => input.type === "key");

describe("ServerBrowserSurface clipboard commands", () => {
  it("sends a keyboard Copy or Cut once and leaves menu Copy working after any shortcut", async () => {
    setup();
    const { screen, input, canvas } = await renderSurface("you");
    await using _screen = screen;
    await userEvent.click(canvas);
    input.focus();
    const prevented: boolean[] = [];
    const onKeyDown = (event: KeyboardEvent) => {
      if (/^[cx]$/i.test(event.key)) prevented.push(event.defaultPrevented);
    };
    window.addEventListener("keydown", onKeyDown);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown) };

    // An unprevented copy or cut key also makes the browser fire copy or cut: here Chromium's
    // Ctrl key binding, on macOS Electron's menu after the Meta keyup.
    for (const [shortcut, cancels] of [
      ["{Control>}x{/Control}", true],
      ["{Control>}c{/Control}", true],
      ["{Meta>}{x>}{/Meta}{/x}", true],
      ["{Control>}{Shift>}c{/Shift}{/Control}", false],
      ["{Control>}{Alt>}x{/Alt}{/Control}", false],
    ] as const) {
      mocks.sent.length = 0;
      prevented.length = 0;
      await userEvent.keyboard(shortcut);
      expect(prevented, shortcut).toEqual([cancels]);
      expect(keys().filter((key) => /^[cx]$/i.test(key.key)).length, shortcut).toBe(2);
      expect(input.value).toBe("\u200b");

      mocks.sent.length = 0;
      expect(document.execCommand("copy")).toBe(true);
      expect(keys(), shortcut).toEqual([
        { type: "key", action: "down", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
        { type: "key", action: "up", key: "c", code: "KeyC", keyCode: 67, modifiers: 2 },
      ]);
    }
  });
});

describe("ServerBrowserSurface frames", () => {
  it("reports a connected stream that never delivers a frame until one arrives", async () => {
    setup();
    const onNoFrames = vi.fn();
    const container = document.createElement("div");
    container.style.cssText = "width: 400px; height: 300px; display: flex;";
    await using _screen = await render(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment-frames")}
        threadId="thread-frames"
        tabId="tab-frames"
        visible
        followSize={false}
        onNoFrames={onNoFrames}
        className="flex-1"
      />,
      { container },
    );
    await vi.waitFor(() => expect(mocks.createClient).toHaveBeenCalled());
    using _timers = fakeTimers();
    const handlers = mocks.createClient.mock.calls.at(-1)![1];
    await act(() => handlers.onConnectedChange(true));
    await act(() => vi.advanceTimersByTime(9_999));
    expect(onNoFrames).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await act(() => vi.advanceTimersByTime(1));
    expect(onNoFrames).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not drawing it");

    await act(() => mocks.painted?.());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  it("[control:sync-fix-48490-hide] pauses frame streaming while document.hidden is true without detaching the viewer", async () => {
    setup();
    let hidden = false;
    using _hidden = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const onNoFrames = vi.fn();
    const container = document.createElement("div");
    container.style.cssText = "width: 400px; height: 300px; display: flex;";
    await using _screen = await render(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment-hidden")}
        threadId="thread-hidden"
        tabId="tab-hidden"
        visible
        followSize={false}
        onNoFrames={onNoFrames}
        className="flex-1"
      />,
      { container },
    );
    await vi.waitFor(() => expect(mocks.createClient).toHaveBeenCalledTimes(1));
    expect(mocks.createClient.mock.calls[0]?.[0]).toMatchObject({ paused: false });
    expect(mocks.stopClient).not.toHaveBeenCalled();

    using _timers = fakeTimers();
    const handlers = requirePresent(mocks.createClient.mock.calls.at(-1))[1];
    await act(() => handlers.onConnectedChange(true));

    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.stopClient).not.toHaveBeenCalled();
    expect(mocks.setPaused).toHaveBeenLastCalledWith(true);

    await act(() => vi.advanceTimersByTime(15_000));
    expect(onNoFrames).not.toHaveBeenCalled();

    hidden = false;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.createClient).toHaveBeenCalledTimes(1);
    expect(mocks.setPaused).toHaveBeenLastCalledWith(false);

    await act(() => vi.advanceTimersByTime(10_000));
    expect(onNoFrames).toHaveBeenCalledOnce();
  });

  it("[control:sync-fix-48490-input] releases held mouse buttons and keys before pausing when document becomes hidden", async () => {
    setup();
    let hidden = false;
    using _hidden = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const { screen, input, canvas } = await renderSurface("you");
    await using _screen = screen;
    canvas.width = 400;
    canvas.height = 300;
    canvas.setPointerCapture = () => undefined;
    const handlers = requirePresent(mocks.createClient.mock.calls.at(-1))[1];
    await act(() => {
      mocks.painted?.();
      handlers.onViewport({ width: 400, height: 300 });
    });

    const rect = canvas.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + rect.height / 2;
    const dragX = startX + 20;
    const dragY = startY + 10;

    let sentAtPause: PreviewStreamInput[] = [];
    mocks.setPaused.mockImplementation((paused) => {
      if (paused) sentAtPause = [...mocks.sent];
    });

    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        buttons: 1,
        clientX: startX,
        clientY: startY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        buttons: 1,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Shift",
        code: "ShiftLeft",
        keyCode: 16,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    const downEvent = mocks.sent.find(
      (entry): entry is Extract<PreviewStreamInput, { type: "mouse" }> =>
        entry.type === "mouse" && entry.action === "down",
    );
    expect(downEvent).toMatchObject({ type: "mouse", action: "down", button: "left", buttons: 1 });

    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(mocks.setPaused).toHaveBeenLastCalledWith(true);
    expect(mocks.sent).toEqual(sentAtPause);
    const moveIndex = sentAtPause.findIndex(
      (entry) => entry.type === "mouse" && entry.action === "move",
    );
    const moveBeforePause = sentAtPause[moveIndex];
    if (moveBeforePause?.type !== "mouse") throw new Error("Missing pointer move");
    expect(moveBeforePause).toBeDefined();
    expect(moveBeforePause.x).not.toBe(downEvent?.x);
    const mouseUpIndex = sentAtPause.findIndex(
      (entry) =>
        entry.type === "mouse" &&
        entry.action === "up" &&
        entry.x === moveBeforePause.x &&
        entry.y === moveBeforePause.y &&
        entry.button === "left" &&
        entry.buttons === 0 &&
        entry.clickCount === 1 &&
        entry.modifiers === 0,
    );
    expect(mouseUpIndex).toBeGreaterThan(moveIndex);
    expect(sentAtPause.filter((entry) => entry.type === "key" && entry.action === "up")).toEqual([
      {
        type: "key",
        action: "up",
        key: "Shift",
        code: "ShiftLeft",
        keyCode: 16,
        modifiers: 0,
      },
    ]);

    mocks.sent.length = 0;
    hidden = false;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        button: 0,
        buttons: 0,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    expect(mocks.sent).toEqual([]);

    sentAtPause = [];
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        buttons: 1,
        clientX: startX,
        clientY: startY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        buttons: 3,
        clientX: dragX,
        clientY: dragY,
        pointerType: "mouse",
        bubbles: true,
      }),
    );
    hidden = true;
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.sent).toEqual(sentAtPause);
    expect(sentAtPause.filter((entry) => entry.type === "mouse" && entry.action === "up")).toEqual([
      {
        type: "mouse",
        action: "up",
        x: moveBeforePause.x,
        y: moveBeforePause.y,
        button: "left",
        buttons: 2,
        clickCount: 1,
        modifiers: 0,
      },
      {
        type: "mouse",
        action: "up",
        x: moveBeforePause.x,
        y: moveBeforePause.y,
        button: "right",
        buttons: 0,
        clickCount: 1,
        modifiers: 0,
      },
    ]);
  });

  it("[control:sync-fix-48490-dialog] retains dialog drafts across reconnects only when the dialog instance ID matches", async () => {
    setup();
    const { screen } = await renderSurface("you");
    await using _screen = screen;

    const authDialog = {
      dialogId: "dialog-auth-1",
      type: "auth",
      message: "Sign in to preview",
      defaultValue: "",
      authChallengeId: "auth-1",
    };
    const emitControl = async (dialog: PreviewStreamControl["dialog"]) => {
      const handlers = requirePresent(mocks.createClient.mock.calls.at(-1))[1];
      await act(() =>
        handlers.onControl?.({ canOperate: true, controller: "you", generation: 1, dialog }),
      );
    };
    const reconnect = async () => {
      const handlers = requirePresent(mocks.createClient.mock.calls.at(-1))[1];
      await act(() => handlers.onConnectedChange(false));
      await act(() => handlers.onConnectedChange(true));
    };

    await emitControl(authDialog);
    await userEvent.fill(screen.getByRole("textbox", { name: "Username" }), "alice");
    await userEvent.fill(screen.getByLabelText("Password"), "s3cr3t");

    await reconnect();
    await emitControl(authDialog);
    await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveValue("alice");
    await expect.element(screen.getByLabelText("Password")).toHaveValue("s3cr3t");

    await emitControl({ ...authDialog, authChallengeId: "auth-2" });
    await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveValue("");
    await expect.element(screen.getByLabelText("Password")).toHaveValue("");
    await userEvent.fill(screen.getByRole("textbox", { name: "Username" }), "bob");
    await userEvent.fill(screen.getByLabelText("Password"), "sample");
    await emitControl({ ...authDialog, dialogId: "dialog-auth-2", authChallengeId: "auth-2" });
    await expect.element(screen.getByRole("textbox", { name: "Username" })).toHaveValue("");
    await expect.element(screen.getByLabelText("Password")).toHaveValue("");

    const promptDialog = {
      dialogId: "dialog-prompt-1",
      type: "prompt",
      message: "Enter token",
      defaultValue: "initial",
    };
    await emitControl(promptDialog);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");
    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "draft-token");

    await reconnect();
    await emitControl(promptDialog);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("draft-token");

    await reconnect();
    await emitControl({ ...promptDialog, dialogId: "dialog-prompt-2" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");

    const legacyPrompt = { type: "prompt", message: "Enter token", defaultValue: "initial" };
    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "draft-two");
    await reconnect();
    await emitControl(legacyPrompt);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("initial");

    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "legacy-draft");
    await emitControl(legacyPrompt);
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("legacy-draft");

    await emitControl({ type: "prompt", message: "Enter backup code", defaultValue: "other" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("other");

    await userEvent.fill(screen.getByRole("textbox", { name: "Dialog response" }), "other-draft");
    await reconnect();
    await emitControl({ type: "prompt", message: "Enter backup code", defaultValue: "other" });
    await expect
      .element(screen.getByRole("textbox", { name: "Dialog response" }))
      .toHaveValue("other");
  });
});

describe("ServerBrowserSurface frame cap", () => {
  it.each([true, false])(
    "[control:sync-fix-52822-panel] resizes with server support %s",
    async (supported) => {
      setup();
      mocks.setFrameCap.mockReturnValue(supported);
      const { screen, canvas } = await renderSurface("you");
      await using _screen = screen;
      expect(mocks.createClient).toHaveBeenCalledOnce();
      const panel = canvas.parentElement;
      if (!panel) throw new Error("Missing canvas panel");
      panel.style.cssText = "width:800px;height:600px;flex:none";
      const width = Math.round(window.devicePixelRatio * 800);
      const height = Math.round(window.devicePixelRatio * 600);
      await vi.waitFor(() => expect(mocks.setFrameCap).toHaveBeenCalledWith(width, height));
      if (supported) {
        expect(mocks.stopClient).not.toHaveBeenCalled();
        expect(mocks.createClient).toHaveBeenCalledOnce();
      } else {
        await vi.waitFor(() => expect(mocks.createClient).toHaveBeenCalledTimes(2));
        expect(mocks.stopClient).toHaveBeenCalledOnce();
        expect(mocks.createClient.mock.calls[1]?.[0]).toMatchObject({
          maxWidth: width,
          maxHeight: height,
        });
      }
    },
  );
});

it("[control:sync-fix-52379] copies page text without the async clipboard", async () => {
  setup();
  const { screen } = await renderSurface("you");
  await using _screen = screen;
  const handlers = mocks.createClient.mock.calls.at(-1)?.[1];
  if (!handlers) throw new Error("No preview client");

  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  using _restore = { [Symbol.dispose]: () => Reflect.deleteProperty(navigator, "clipboard") };
  const copied: string[] = [];
  using command = vi.spyOn(document, "execCommand").mockImplementation(() => {
    const target = document.activeElement;
    if (target instanceof HTMLTextAreaElement) copied.push(target.value);
    return true;
  });

  await act(() => handlers.onClipboard?.("copied from the page"));
  await vi.waitFor(() => expect(copied).toEqual(["copied from the page"]));
  expect(command).toHaveBeenCalledWith("copy");
});
