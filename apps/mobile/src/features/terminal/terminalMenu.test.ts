import { describe, expect, it } from "vite-plus/test";

import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { DEFAULT_TERMINAL_ID, type ProjectScript } from "@cocode/contracts";

import { getTerminalLabel } from "@cocode/shared/terminalLabels";

import { menuActionsFromAppBarItems } from "../../components/ui/menuActionItems";
import {
  threadTerminalMenu,
  nextOpenTerminalId,
  previousLiveTerminalId,
  type TerminalMenuSession,
} from "./terminalMenu";

function makeMenuSession(input: {
  readonly terminalId: string;
  readonly status: TerminalMenuSession["status"];
}): TerminalMenuSession {
  return {
    terminalId: input.terminalId,
    cwd: null,
    status: input.status,
    hasRunningSubprocess: false,
    displayLabel: getTerminalLabel(input.terminalId),
    updatedAt: null,
  };
}

describe("nextOpenTerminalId", () => {
  it("avoids the mounted primary tab when the session list is still empty", () => {
    expect(
      nextOpenTerminalId({
        listedTerminalIds: [],
        activeRouteTerminalId: DEFAULT_TERMINAL_ID,
      }),
    ).toBe("term-2");
  });
});

describe("previousLiveTerminalId", () => {
  it("prefers the nearest live session below the exited id", () => {
    expect(
      previousLiveTerminalId({
        sessions: [
          makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" }),
          makeMenuSession({ terminalId: "term-2", status: "running" }),
          makeMenuSession({ terminalId: "term-3", status: "exited" }),
          makeMenuSession({ terminalId: "term-4", status: "running" }),
        ],
        exitedTerminalId: "term-3",
      }),
    ).toBe("term-2");
  });
});

describe("threadTerminalMenu", () => {
  const scripts: ReadonlyArray<ProjectScript> = [
    {
      id: "setup",
      name: "Setup Worktree",
      command: "bash scripts/cocode-setup.sh",
      icon: "configure",
      runOnWorktreeCreate: true,
    },
    {
      id: "archive",
      name: "Archive Worktree",
      command: "bash scripts/cocode-archive.sh",
      icon: "configure",
      runOnWorktreeCreate: false,
      runOnSettle: true,
    },
  ];

  it("[control:sync-fix-49836] places terminal sessions and Open new terminal before project scripts", () => {
    const menu = threadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: true,
      projectScripts: scripts,
      terminalSessions: [makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" })],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    const items = requirePresent(menu).items;
    expect(menuActionsFromAppBarItems(items).map((action) => action.id)).toEqual([
      `terminal-${DEFAULT_TERMINAL_ID}`,
      "terminal-new",
      "script-setup",
      "script-archive",
    ]);
    expect(items.map((section) => section.id)).toEqual(["terminals", "scripts"]);
  });

  it("[control:sync-fix-49836-empty] places Open new terminal before the empty project scripts placeholder", () => {
    const menu = threadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: false,
      projectScripts: [],
      terminalSessions: [],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    const items = requirePresent(menu).items;
    expect(
      menuActionsFromAppBarItems(items).map((action) => [action.id, action.attributes?.disabled]),
    ).toEqual([
      ["terminal-new", true],
      ["script-none", true],
    ]);
  });
});
