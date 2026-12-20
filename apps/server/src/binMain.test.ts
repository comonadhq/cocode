import * as NodeNet from "node:net";
import { expect, it, vi } from "vite-plus/test";
import packageJson from "../package.json" with { type: "json" };
import { runCliCommand } from "./binMain.ts";

it.each([
  { flag: "--version", term: "dumb", color: false },
  { flag: "-v", term: "xterm", color: true },
])(
  "[control:sync-cost-49989-2154cb] prints $flag without loading the socket guards",
  async ({ flag, term, color }) => {
    const args = process.argv;
    const previousTimeout = NodeNet.getDefaultAutoSelectFamilyAttemptTimeout();
    const originalSetTos = (NodeNet.Socket.prototype as { setTypeOfService?: unknown })
      .setTypeOfService;
    using write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(250);
      process.argv = [process.execPath, "cocode", flag];
      vi.stubEnv("TERM", term);
      vi.stubEnv("NO_COLOR", undefined);
      vi.stubEnv("FORCE_COLOR", "1");
      await runCliCommand();
      const { version } = packageJson;
      expect(NodeNet.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(250);
      expect((NodeNet.Socket.prototype as { setTypeOfService?: unknown }).setTypeOfService).toBe(
        originalSetTos,
      );
      expect(write.mock.calls).toEqual([
        [
          color
            ? `\x1b[1mcocode\x1b[0m \x1b[2mv\x1b[0m\x1b[1m${version}\x1b[0m\n`
            : `cocode v${version}\n`,
        ],
      ]);
    } finally {
      NodeNet.setDefaultAutoSelectFamilyAttemptTimeout(previousTimeout);
      process.argv = args;
      vi.unstubAllEnvs();
    }
  },
);
