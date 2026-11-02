import { describe, expect, it } from "vite-plus/test";

import { threadWaitsOnUser, type ThreadWaitsOnUserInput } from "./threadSettled.ts";

const SETTLED: ThreadWaitsOnUserInput = {
  activityRun: { status: "completed" },
  hasQueuedMessages: false,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
};

describe("threadWaitsOnUser", () => {
  it.each<readonly [string, ThreadWaitsOnUserInput, boolean]>([
    ["waits after a completed run with nothing pending", SETTLED, true],
    [
      "waits after the user stopped the run",
      { ...SETTLED, activityRun: { status: "interrupted" } },
      true,
    ],
    ["does not wait before the thread has any run", { ...SETTLED, activityRun: null }, false],
    ["works while a run starts", { ...SETTLED, activityRun: { status: "starting" } }, false],
    [
      "works while a run drains its effects",
      { ...SETTLED, activityRun: { status: "waiting" } },
      false,
    ],
    [
      "works while a run waits in the queue to start",
      { ...SETTLED, activityRun: { status: "queued" } },
      false,
    ],
    [
      "holds the user's next message in a held queue or the outbox",
      { ...SETTLED, hasQueuedMessages: true },
      false,
    ],
    ["waits on an approval first", { ...SETTLED, hasPendingApprovals: true }, false],
    [
      "waits on a question, secret request or link request first",
      { ...SETTLED, hasPendingUserInput: true },
      false,
    ],
  ])("%s", (_name, input, expected) => {
    expect(threadWaitsOnUser(input)).toBe(expected);
  });
});
