import type { WrappedHistory } from "@cocode/contracts/wrapped";
import { expect, it } from "vite-plus/test";

import { buildWrappedReport, wrappedFamilyOf } from "./wrappedReport.ts";

it("[control:sync018-wrapped] counts a moved thread once and keeps distinct threads sent at the same time", () => {
  const at = Date.parse("2026-12-01T14:02:00Z");
  const original: WrappedHistory = {
    threads: ["private-thread-id"],
    models: [],
    prompts: [{ t: 0, at, f: "codex" }],
    turns: [],
    tasks: [],
    settled: [[0, at + 3000]],
  };
  const copy: WrappedHistory = {
    ...original,
    threads: [...original.threads, "other-private-thread-id"],
    prompts: [...original.prompts, { t: 1, at, f: "claude" }],
  };
  const report = buildWrappedReport([original, copy], "UTC");
  expect(report.daily).toEqual([{ day: "2026-12-01", prompts: 2 }]);
  expect(report.settledThreads).toBe(1);
  expect(report).toEqual(buildWrappedReport([copy, original], "UTC"));
  expect(JSON.stringify(report)).not.toContain("private-thread-id");
});

it("[control:sync018-wrapped-providers] separates Grok from Cursor and attributes hosted models to their maker", () => {
  expect(wrappedFamilyOf("grok", "grok-build")).toBe("grok");
  expect(wrappedFamilyOf("cursor", "composer")).toBe("cursor");
  expect(wrappedFamilyOf("githubCopilot", "claude-opus")).toBe("claude");
});
