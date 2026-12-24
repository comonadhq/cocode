import { expect } from "e2e";

import { runPromise, test, WEB } from "./cocode.ts";
import { enableFailingCodex } from "./failing-codex.ts";

// The bug refused before the title model with "This thread has no messages to title yet."
test(
  "Regenerate title on a fresh fork reaches the title model with the inherited history",
  WEB,
  async ({ cocode, app, screen }) => {
    const restore = await runPromise(
      enableFailingCodex(app.baseUrl ?? "", "scenarios run no model"),
    );
    try {
      const project = await cocode.project("demo");
      const thread = await cocode.thread({ project, title: "Earlier work", messages: ["first"] });
      await cocode.open(thread);

      await expect(screen.getByText("first fixture turn complete", { exact: false })).toBeVisible();
      await screen.getByRole("button", "Fork from this response").first().tap();
      const forkActions = screen.getByRole("button", "Thread actions for Earlier work fork");
      await expect(forkActions).toBeVisible();

      await forkActions.tap();
      await screen.getByRole("menuitem", "Regenerate title").tap();
      await expect(screen.getByText("Failed to regenerate thread title")).toBeVisible();
      await app.screenshot("regenerate-result");
      await expect(screen.getByText("Codex CLI command", { exact: false })).toBeVisible();
    } finally {
      await runPromise(restore);
    }
  },
);
