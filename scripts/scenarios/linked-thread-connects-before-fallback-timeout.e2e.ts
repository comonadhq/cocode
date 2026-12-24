/// <reference lib="dom" />
import { expect } from "e2e";

import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { environmentId, makeState, runPromise, test, WEB } from "./cocode.ts";

test(
  "Connect to interact opens the editable thread before a silent fallback times out",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    await cocode.project("primary");
    const primary = app.baseUrl ?? "";
    const secondServer = startSecondServer(primary);
    try {
      const { host } = await secondServer.ready;
      const alternate = new URL(host);
      alternate.hostname = "127.0.0.2";
      await secondServer.link({ alternateUrls: [alternate.origin], access: "full-access" });

      const second = makeState(SECOND_HOME).state;
      const project = await second.project("linked");
      const thread = await second.thread({
        project,
        title: "Linked handoff",
        messages: ["first"],
      });
      const via = await runPromise(environmentId(primary));
      const target = await runPromise(environmentId(host));

      await browser.addInitScript((fallback) => {
        const fetchActual = globalThis.fetch;
        globalThis.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (url.origin !== fallback || url.pathname !== "/.well-known/cocode/environment") {
            // oxlint-disable-next-line effecttsgo/global-fetch -- This interception runs inside the browser.
            return fetchActual(input, init);
          }
          // The browser's network silently drops this route. The preferred address is still real.
          return new Promise((_, reject) => {
            const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        };
      }, alternate.origin);

      await cocode.open(`/linked/${via}/${target}/${thread.threadId}`);
      await screen.getByRole("heading", "Linked handoff").waitFor();
      await screen.getByRole("button", "Connect to interact").tap();

      try {
        await expect
          .poll(() => browser.evaluate(() => location.pathname), { timeout: 4_000 })
          .toBe(`/${target}/${encodeURIComponent(thread.threadId)}`);
      } finally {
        await app.screenshot("linked-thread-after-connect");
      }
    } finally {
      await secondServer.stop();
    }
  },
);
