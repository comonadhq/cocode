/// <reference lib="dom" />
import { ThreadId } from "@cocode/contracts/baseSchemas";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { COCODE_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./cocode.ts";

type Observed = { attached: string[]; closedEvents: number };

declare global {
  interface Window {
    loadingTerminalObserved: Observed;
  }
}

test(
  "A panel terminal closed by another client while it loads leaves the panel",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    await browser.emulateMedia({ colorScheme: "dark" });
    const cwd = await cocode.project("demo");
    const thread = await cocode.thread({
      project: cwd,
      title: "Loading terminal",
      messages: ["first"],
    });
    const threadId = ThreadId.make(thread.threadId);

    await browser.addInitScript(() => {
      const observed: Observed = { attached: [], closedEvents: 0 };
      window.loadingTerminalObserved = observed;
      const sockets = new WeakSet<WebSocket>();
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        const attach =
          typeof data === "string"
            ? /"terminal\.attach".*?"terminalId":"([^"]+)"/.exec(data)
            : null;
        if (attach?.[1]) observed.attached.push(attach[1]);
        if (!sockets.has(this)) {
          sockets.add(this);
          this.addEventListener("message", (event) => {
            if (typeof event.data === "string" && event.data.includes('"type":"closed"')) {
              observed.closedEvents += 1;
            }
          });
        }
        return send.call(this, data);
      };
    });
    // The app loads the renderer once at startup; hold only the fetch the panel terminal makes.
    let holdRenderer = false;
    const rendererRequested = Promise.withResolvers<void>();
    const rendererReleased = Promise.withResolvers<void>();
    await browser.route(/ghostty-vt[^/?]*\.wasm$/, async (route) => {
      if (holdRenderer) {
        rendererRequested.resolve();
        await rendererReleased.promise;
      }
      await route.continue();
    });

    await cocode.open(thread);
    const togglePanel = screen.getByRole("button", "Toggle right panel");
    await togglePanel.waitFor();
    holdRenderer = true;
    await togglePanel.tap();
    await screen.getByRole("button", /^Terminal/).tap();
    const tab = screen.getByRole("button", "Close Terminal 1", { exact: true });
    await tab.waitFor();
    await rendererRequested.promise;
    await expect
      .poll(() => browser.evaluate(() => window.loadingTerminalObserved.attached[0] ?? ""))
      .not.toBe("");
    const terminalId = requirePresent(
      await browser.evaluate(() => window.loadingTerminalObserved.attached[0] ?? null),
    );

    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(COCODE_HOME, app.baseUrl ?? "");
        yield* client["terminal.close"]({ threadId, terminalId, deleteHistory: true });
      }).pipe(Effect.scoped),
    );
    await expect
      .poll(() => browser.evaluate(() => window.loadingTerminalObserved.closedEvents))
      .toBeGreaterThan(0);
    rendererReleased.resolve();

    await app.screenshot("after-close-while-loading");
    await expect(tab).toBeHidden();
  },
);
