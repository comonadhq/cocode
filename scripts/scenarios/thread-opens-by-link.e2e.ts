import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ cocode, app, screen }) => {
    const project = await cocode.project("demo");
    const thread = await cocode.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await cocode.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
