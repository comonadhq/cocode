import * as HostProcess from "@cocode/shared/HostProcess";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { COCODE_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./cocode.ts";

const CHAT_NEW =
  HostProcess.Platform.defaultValue() === "darwin"
    ? { kept: "⌘N", edited: "⇧⌘O" }
    : { kept: "Ctrl+N", edited: "Ctrl+Shift+O" };

test(
  "Editing one inherited shortcut keeps the other shortcut for the same command",
  WEB,
  async ({ cocode, app, screen }) => {
    await cocode.project("inherited-shortcuts");
    const keybindingsPath = `${COCODE_HOME}/userdata/keybindings.json`;
    const original = await runPromise(
      Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(keybindingsPath)),
    );

    try {
      await runPromise(
        Effect.flatMap(FileSystem.FileSystem, (fs) =>
          fs.writeFileString(
            keybindingsPath,
            '[{ "key": "enter", "command": "commandPalette.toggle", "when": "!rightPanelOpen" }]\n',
          ),
        ),
      );
      await cocode.open("/settings/keybindings");
      const search = screen.getByLabel("Search keybindings");
      await search.fill("Command Palette");
      await screen
        .getByRole("button", "Edit shortcut for Command Palette: Toggle: Enter")
        .waitFor();

      await search.fill("Chat: New");
      const unchanged = screen.getByRole(
        "button",
        `Edit shortcut for Chat: New: ${CHAT_NEW.kept}`,
        { exact: true },
      );
      await unchanged.waitFor();
      await screen.getByRole("button", `Edit shortcut for Chat: New: ${CHAT_NEW.edited}`).tap();
      await screen.getByRole("textbox", "Keybinding for Chat: New", { exact: true }).press("F8");
      await screen.getByRole("button", "Save", { exact: true }).tap();
      await screen
        .getByRole("button", "Edit shortcut for Chat: New: F8", { exact: true })
        .waitFor();

      try {
        await expect(unchanged).toBeVisible();
      } finally {
        await app.screenshot("chat-new-shortcuts-after-edit");
      }
    } finally {
      await runPromise(
        Effect.flatMap(FileSystem.FileSystem, (fs) =>
          fs.writeFileString(keybindingsPath, original),
        ),
      );
    }
  },
);
