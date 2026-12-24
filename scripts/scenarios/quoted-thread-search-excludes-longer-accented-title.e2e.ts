import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test(
  "Quoted thread search excludes longer words after an accent",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    const project = await cocode.project("demo");
    await cocode.open("/");
    await screen.getByRole("button", "New thread in demo", { exact: true }).first().waitFor();
    const match = await cocode.thread({ project, title: "Open Cafe today", messages: ["Start"] });
    const longer = "Open Cafe\u0301teria";
    await cocode.thread({ project, title: longer, messages: ["Start"] });
    await cocode.open(match);
    await screen.getByText("first fixture turn complete").waitFor();

    await browser.keyboard.press("ControlOrMeta+k");
    const palette = screen.getByRole("dialog", "Command palette");
    await palette.getByRole("combobox").fill("open cafe");
    await palette.getByText(longer, { exact: true }).waitFor();
    await palette.getByRole("combobox").fill('"open cafe"');
    await palette.getByText("Open Cafe today", { exact: true }).waitFor();

    await app.screenshot("quoted-title-results");
    await expect(palette.getByText(longer, { exact: true })).toHaveCount(0);
  },
);
