import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test(
  "Quoted thread search finds an acronym before an accented title word",
  WEB,
  async ({ cocode, app, screen }) => {
    const project = await cocode.project("demo");
    const composed = "Open APIÉditeur";
    const decomposed = "Open APIE\u0301diteur";
    const shouted = "Open APIE\u0301DITEUR";
    await cocode.thread({ project, title: shouted, messages: ["Start"] });
    await cocode.thread({ project, title: decomposed, messages: ["Start"] });
    const thread = await cocode.thread({ project, title: composed, messages: ["Start"] });
    await cocode.open(thread);

    await screen.getByRole("combobox", "Search threads").fill('"open api"');
    const results = screen.getByRole("listbox", "Thread search results");
    await results.getByText(composed, { exact: true }).waitFor();
    await app.screenshot("quoted-acronym-title-results");
    await expect(results.getByText(decomposed, { exact: true })).toBeVisible();
    await expect(results.getByText(shouted, { exact: true })).toBeHidden();
  },
);
