import { stripDisplayedPlanMarkdown } from "@cocode/shared/proposedPlanText";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCollapsedProposedPlanPreviewMarkdown,
  buildProposedPlanMarkdownFilename,
} from "./proposedPlan";

describe("buildCollapsedProposedPlanPreviewMarkdown", () => {
  it.each(["node smoke-check.mjs", "[0]: <>"])(
    "keeps an exact-fit preview with %s in the code example",
    (example) => {
      const body = Array.from({ length: 7 }, (_, index) => `Step ${index + 1}`).join("\n");
      const plan = ["```sh", example, "```", "", "# Release plan", "", body].join("\n");
      const displayed = stripDisplayedPlanMarkdown(plan);
      expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 10 })).toBe(displayed);
      expect(
        buildCollapsedProposedPlanPreviewMarkdown(`${plan}\nAnother step`, { maxLines: 10 }),
      ).toBe(`${displayed}\n\n...`);
    },
  );

  it("closes a code block the preview cuts through, so the ellipsis stays outside it", () => {
    const plan = [
      "- Step",
      "  ```ts",
      "  const a = 1;",
      "  const b = 2;",
      "  ```",
      "",
      "Done.",
    ].join("\n");
    expect(buildCollapsedProposedPlanPreviewMarkdown(plan, { maxLines: 3 })).toBe(
      ["- Step", "  ```ts", "  const a = 1;", "  ```", "", "..."].join("\n"),
    );
  });

  it("keeps Markdown escapes in a title-only preview", () => {
    expect(buildCollapsedProposedPlanPreviewMarkdown("# Fix \\*.ts\n")).toBe("Fix \\*.ts");
  });
});

describe("buildProposedPlanMarkdownFilename", () => {
  it("[control:sync-fix-53392] keeps accented and non-Latin plan titles readable", () => {
    for (const [markdown, filename] of [
      ["# Café Résumé Plan\n", "cafe-resume-plan.md"],
      ["# 修复登录问题\n", "修复登录问题.md"],
      ["# Исправить вход\n", "исправить-вход.md"],
    ] satisfies [string, string][]) {
      expect(buildProposedPlanMarkdownFilename(markdown)).toBe(filename);
    }
  });

  it("[control:sync-fix-53392-limit] caps the title by UTF-8 bytes without splitting a character", () => {
    const title =
      "Improve login security and account recovery with accessible screens and clear validation messages for everyone";
    expect(buildProposedPlanMarkdownFilename(`# ${title}\n`)).toBe(
      `${title.toLowerCase().replaceAll(" ", "-")}.md`,
    );
    const filename = buildProposedPlanMarkdownFilename(`# ${"a".repeat(237)}𠮷b\n`);
    expect(filename).toBe(`${"a".repeat(237)}.md`);
  });
});
