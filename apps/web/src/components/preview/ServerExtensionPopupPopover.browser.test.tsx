import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

import { render } from "../../../test/render";
import { ServerExtensionPopupPopover } from "./ServerExtensionPopupPopover";

it("retains keyboard focus after clicking the popup canvas so typed input reaches the stream", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const sockets: Array<{ readyState: number; dispatchOpen: () => void }> = [];

  class FakeWebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;
    readyState = FakeWebSocket.CONNECTING;
    binaryType = "arraybuffer";
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;

    constructor(_url: string | URL) {
      super();
      const handle = {
        get readyState() {
          return socket.readyState;
        },
        dispatchOpen: () => {
          socket.readyState = FakeWebSocket.OPEN;
          const event = new Event("open");
          socket.onopen?.(event);
          socket.dispatchEvent(event);
        },
      };
      const socket = this;
      sockets.push(handle);
    }

    send(data: string) {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    }

    close() {
      this.readyState = FakeWebSocket.CLOSED;
    }
  }

  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  const preparedAtom = Atom.make(
    Option.some({
      httpBaseUrl: "http://127.0.0.1:13773",
      httpAuthorization: null,
    }),
  );
  const preparedSpy = vi
    .spyOn(environmentSession, "preparedConnectionValueAtom")
    .mockReturnValue(
      preparedAtom as unknown as ReturnType<typeof environmentSession.preparedConnectionValueAtom>,
    );

  const anchor = document.createElement("button");
  anchor.textContent = "Anchor";
  document.body.appendChild(anchor);
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <ServerExtensionPopupPopover
          environmentId={EnvironmentId.make("env-popup-focus")}
          threadId={ThreadId.make("thread-1")}
          tabId="tab-1"
          popup={{
            popupId: "popup-1",
            extensionId: "aeblfdkhhhdcdjpifhhbdiojplfjncoa",
            extensionName: "Demo Vault",
            width: 320,
            height: 240,
          }}
          anchor={anchor}
          onClose={() => {}}
        />
      </AppAtomRegistryProvider>,
      { router: false }, // Renders a standalone popup popover without route navigation.
    );

    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    sockets.at(-1)!.dispatchOpen();

    const canvas = document.querySelector("canvas");
    expect(canvas).not.toBeNull();
    await userEvent.click(canvas!);
    await userEvent.keyboard("pw");

    const keyDowns = sent.filter(
      (message) => message["type"] === "key" && message["action"] === "down",
    );
    expect(keyDowns.map((message) => message["key"])).toEqual(["p", "w"]);
    expect(sent.some((message) => message["type"] === "mouse")).toBe(true);
    await expect.element(page.getByRole("dialog", { name: "Demo Vault popup" })).toBeVisible();
  } finally {
    preparedSpy.mockRestore();
    globalThis.WebSocket = originalWebSocket;
    anchor.remove();
  }
});
