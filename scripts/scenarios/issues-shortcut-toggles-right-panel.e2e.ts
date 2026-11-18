import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test(
  "[control:nightly-issue-shortcut] The Issues shortcut toggles the panel",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    await cocode.project("demo");
    await cocode.open("/issues?selectedProjectId=demo&tracker=github&scope=example/demo&key=42");

    const toggle = screen.getByRole("button", "Toggle right panel");
    await screen.getByRole("button", { name: "Toggle right panel", pressed: true }).waitFor();

    await browser.keyboard.press("ControlOrMeta+Alt+b");
    await app.screenshot("after-close-shortcut");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");

    await browser.keyboard.press("ControlOrMeta+Alt+b");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  },
);
