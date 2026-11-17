import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";

import { closingTerminalIds, holdTerminalIdWhileClosing } from "./closingTerminals";

it("keeps a closing terminal's ID out of reach until its last close settles", async () => {
  const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  const otherThread = { ...thread, threadId: ThreadId.make("other") };
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();

  const firstClose = holdTerminalIdWhileClosing(thread, "term-1", () => first.promise);
  const secondClose = holdTerminalIdWhileClosing(thread, "term-1", () => second.promise);
  expect(closingTerminalIds(thread)).toEqual(["term-1"]);
  expect(closingTerminalIds(otherThread)).toEqual([]);

  first.reject(new Error("close failed"));
  await expect(firstClose).rejects.toThrow("close failed");
  expect(closingTerminalIds(thread)).toEqual(["term-1"]);

  second.resolve();
  await secondClose;
  expect(closingTerminalIds(thread)).toEqual([]);
});
