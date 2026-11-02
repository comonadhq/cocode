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
    ["waits on the user after a completed run", SETTLED, true],
    [
      "waits on the user after an interrupted run",
      { ...SETTLED, activityRun: { status: "interrupted" } },
      true,
    ],
    ["does not wait when the thread has no run", { ...SETTLED, activityRun: null }, false],
    [
      "does not wait while a run is queued",
      { ...SETTLED, activityRun: { status: "queued" } },
      false,
    ],
    [
      "does not wait while a run drains its effects",
      { ...SETTLED, activityRun: { status: "waiting" } },
      false,
    ],
    [
      "does not wait while a message is queued or held",
      { ...SETTLED, hasQueuedMessages: true },
      false,
    ],
    [
      "does not wait while an approval is pending",
      { ...SETTLED, hasPendingApprovals: true },
      false,
    ],
    ["does not wait while user input is pending", { ...SETTLED, hasPendingUserInput: true }, false],
  ])("%s", (_name, input, expected) => {
    expect(threadWaitsOnUser(input)).toBe(expected);
  });
});
