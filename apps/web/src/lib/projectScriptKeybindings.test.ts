import { compileResolvedKeybindingsConfig } from "@cocode/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import { keybindingValueForCommand } from "./projectScriptKeybindings";

describe("keybindingValueForCommand", () => {
  it("[control:sync-fix-51646] ignores conditional rules the script editors cannot edit or remove", () => {
    const command = "script.test.run" as const;
    expect(
      keybindingValueForCommand(
        compileResolvedKeybindingsConfig([
          { key: "mod+1", command },
          { key: "mod+2", command, when: "terminalFocus" },
        ]),
        command,
      ),
    ).toBe("mod+1");
    expect(
      keybindingValueForCommand(
        compileResolvedKeybindingsConfig([{ key: "mod+2", command, when: "false" }]),
        command,
      ),
    ).toBeNull();
  });
});
