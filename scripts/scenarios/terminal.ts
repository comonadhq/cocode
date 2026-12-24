import type { Browser } from "@e2e-dev/web";
import { expect, type Locator } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { runPromise } from "./cocode.ts";

/**
 * Types a command until the shell runs it. A shell that still starts can lose the first characters.
 * The path has no quotes, because half of a quoted path leaves the shell in an open string.
 */
export async function waitForShell(browser: Browser, terminal: Locator, folder: string) {
  const marker = `${folder}/shell-ready`;
  const read = FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(marker)),
    Effect.orElseSucceed(() => ""),
  );
  await expect
    .poll(
      async () => {
        await terminal.focus();
        await browser.keyboard.type(`echo ready > ${marker.replaceAll(/[^\w./-]/g, "\\$&")}`);
        await browser.keyboard.press("Enter");
        return runPromise(read);
      },
      { timeout: 30_000 },
    )
    .toBe("ready\n")
    .catch(() => {
      throw new Error("The terminal shell did not start.");
    });
}
