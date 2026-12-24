import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";
import { openProjectFile } from "./file-picker.ts";

test(
  "An explicitly opened HTML report in a dot-prefixed folder renders its contents",
  WEB,
  async ({ cocode, app, screen, browser }) => {
    const project = await cocode.project("demo", {
      ".reports/report.html": "<!doctype html><html><body><h1>Quarterly report</h1></body></html>",
    });
    const thread = await cocode.thread({ project, title: "Review report", messages: ["Start"] });
    await cocode.open(thread);
    await expect(screen.getByText("fixture turn complete", { exact: false })).toBeVisible();

    await openProjectFile(browser, screen, "report.html");

    const document = browser.frameLocator('iframe[title=".reports/report.html"]');
    try {
      await expect(document.locator("body")).toContainText("Quarterly report");
    } finally {
      await app.screenshot("report-preview");
    }
  },
);
