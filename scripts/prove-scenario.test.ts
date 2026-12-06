import { describe, expect, it } from "@effect/vitest";

import { buildProof, readSide } from "./prove-scenario.ts";

const report = (
  exitCode: number,
  error?: { code: string; message: string },
  status = error ? "failed" : "passed",
) => ({
  run: {
    results: [
      { titlePath: ["Another scenario the run did not select"], attempts: [] },
      {
        titlePath: ["Tab reaches the submit button"],
        attempts: [
          {
            status,
            steps: [
              { api: "app.open", label: "/pair#token=secret", status: "passed" },
              { api: "expect.toBeFocused", label: "Continue", status: error ? "failed" : "passed" },
            ],
            ...(error === undefined ? {} : { error }),
            artifacts: [
              { kind: "screenshot", path: "tab/attempt-1/screenshots/001-after-tab.png" },
              { kind: "video", path: "tab/attempt-1/video/video.webm" },
            ],
          },
        ],
      },
    ],
  },
});

const passed = report(0);
const failed = report(1, { code: "ASSERTION_FAILED", message: "expected: focused" });
const brokenScenario = report(1, { code: "LOCATOR_NOT_FOUND", message: "no node" });
const twoTests = { run: { results: [...passed.run.results, ...failed.run.results] } };
// e2e exits 0 when the test skips itself at runtime.
const skipped = report(0, undefined, "skipped");

describe("prove-scenario", () => {
  it.each([
    { base: failed, head: passed, failsOnBase: true, passesOnHead: true, verdict: /^Proven/ },
    {
      base: passed,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /passes on base/,
    },
    { base: failed, head: failed, failsOnBase: true, passesOnHead: false, verdict: /still fails/ },
    {
      base: brokenScenario,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /could not run on base/,
    },
    {
      base: failed,
      head: skipped,
      failsOnBase: true,
      passesOnHead: false,
      verdict: /could not run on head/,
    },
    {
      base: failed,
      head: twoTests,
      failsOnBase: true,
      passesOnHead: false,
      verdict: /could not run on head .*exactly one/,
    },
    // e2e writes no report when the app does not start.
    {
      base: undefined,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /could not run on base/,
    },
  ])("reports $verdict", (row) => {
    const proof = buildProof(
      readSide("aaaaaaaaaaaa", "/out/base/results", row.base),
      readSide("bbbbbbbbbbbb", "/out/head/results", row.head),
      (path) => path,
    );
    expect(proof).toMatchObject({ failsOnBase: row.failsOnBase, passesOnHead: row.passesOnHead });
    expect(proof.verdict).toMatch(row.verdict);
  });
});
