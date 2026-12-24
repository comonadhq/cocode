import { expect } from "e2e";

import { MOBILE, MOBILE_COCODE_HOME } from "../e2e.config.ts";
import { makeState, runPromise } from "./cocode.ts";
import { IOS, test } from "./cocode-mobile.ts";

test(
  "[control:scenario-local-simulator] Opening a thread on iOS soon after its checkout failed shows the worktree setup failure",
  IOS,
  async ({ cocode, app, screen }) => {
    const project = await cocode.project("failed-checkout", {
      "cocode.json": JSON.stringify({ worktreeSparsePatternsPath: "missing-patterns.txt" }),
    });
    // Load the app before the checkout fails: the server keeps a failed setup for 30 seconds.
    await cocode.open();
    await screen.getByText("No threads yet", { exact: false }).first().waitFor({
      timeout: 120_000,
    });
    const primary = makeState(MOBILE_COCODE_HOME, { COCODE_PORT: String(MOBILE.serverPort) });
    await runPromise(
      primary.cli(
        [
          "thread",
          "start",
          project,
          "Review the demo",
          "--worktree",
          "main",
          "--provider",
          "devReplay",
          "--model",
          "showcase",
          "--wait",
          "--json",
        ],
        [1],
      ),
    );
    await screen.getByText("Review the demo", { exact: false }).first().tap({ timeout: 10_000 });
    await screen.getByRole("button", "Retry workspace preparation").waitFor({ timeout: 30_000 });
    await app.screenshot("checkout-failure-on-open");
    await expect(screen.getByText("Worktree setup failed", { exact: false }).first()).toBeVisible();
  },
);
