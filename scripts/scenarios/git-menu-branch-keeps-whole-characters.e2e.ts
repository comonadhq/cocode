import { expect } from "e2e";

import { run } from "./shell.ts";
import { runPromise } from "./cocode.ts";
import { IOS, test } from "./cocode-mobile.ts";

// The Git menu shows 9 units, "…" and the last 8; each emoji straddles one cut.
const BRANCH = "feature/😀-long-branch-name-😀-panels";

test(
  "The Git menu's branch title keeps whole characters at both cuts",
  IOS,
  async ({ cocode, app, screen }) => {
    const project = await cocode.project("demo");
    await runPromise(run("git", ["checkout", "--quiet", "-b", BRANCH], { cwd: project }));
    await cocode.thread({ project, title: "Branch work", messages: ["first"] });
    await cocode.open();

    await screen.getByText("Branch work", { exact: false }).first().tap({ timeout: 120_000 });
    await screen.getByRole("button", "Git controls").tap({ timeout: 60_000 });
    const title = screen.getByText("feature/", { exact: false }).first();
    await title.waitFor({ timeout: 30_000 });
    await app.screenshot("git-menu");
    await expect(title).toHaveText("feature/…-panels, Clean");
  },
);
