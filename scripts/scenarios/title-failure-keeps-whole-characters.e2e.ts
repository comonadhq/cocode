import { expect } from "e2e";

import { runPromise, test, WEB } from "./cocode.ts";
import { enableFailingCodex } from "./failing-codex.ts";

const PREFIX = "Codex CLI command failed: ";
const KEPT = `${PREFIX}${"The title model refused this request. ".repeat(10)}`.slice(0, 298);
// The emoji's two UTF-16 units straddle unit 299, where the server cuts the failure message.
const ERROR = `${KEPT.slice(PREFIX.length)}😀 and the rest of the error`;

test(
  "A long title regeneration failure ends without a broken character",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    const restore = await runPromise(enableFailingCodex(app.baseUrl ?? "", ERROR));
    try {
      const project = await cocode.project("demo");
      const thread = await cocode.thread({ project, title: "Earlier work", messages: ["first"] });
      await cocode.open(thread);

      await screen.getByRole("button", "Thread actions for Earlier work").tap();
      await screen.getByRole("menuitem", "Regenerate title").tap();
      await expect(screen.getByText("Failed to regenerate thread title")).toBeVisible();
      // Read the toast once: it closes by itself, and its four-line clamp hides the cut.
      const message = await browser.locator('[data-slot="toast-description"]').textContent();
      await app.screenshot("regenerate-failed");
      expect(message).toBe(`${KEPT}…`);
    } finally {
      await runPromise(restore);
    }
  },
);
