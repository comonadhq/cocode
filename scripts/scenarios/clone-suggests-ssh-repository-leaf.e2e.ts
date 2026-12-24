import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";
import { openAddProject } from "./add-project.ts";

test(
  "A clone suggests the repository folder when an SSH parent contains a question mark",
  WEB,
  async ({ cocode, app, screen }) => {
    await cocode.project("demo");
    await cocode.open();
    await screen.getByTestId("composer-editor").waitFor();
    const palette = screen.getByRole("dialog", "Command palette");
    await openAddProject(screen);
    await palette.getByRole("option", /^Git URL/).tap();
    await palette.getByRole("combobox").fill("git@host.example:team?region=us/repo.git");
    await screen.getByRole("button", "Continue (Enter)").tap();
    await screen.getByRole("button", /^(?:Create & )?Clone \(/).waitFor();
    const destination = palette.getByRole("combobox");
    await app.screenshot("ssh-clone-destination");
    expect(await destination.inputValue()).toMatch(/\/repo\/?$/);
  },
);
