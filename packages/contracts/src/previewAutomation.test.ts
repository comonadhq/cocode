import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { PreviewAutomationEvaluateInput } from "./previewAutomation.ts";

describe("PreviewAutomationEvaluateInput", () => {
  const decode = Schema.decodeUnknownExit(PreviewAutomationEvaluateInput);

  it("[control:sync-fix-52225] trims only the edges of an expression", () => {
    expect(decode({ expression: "1+1 " })).toEqual(Exit.succeed({ expression: "1+1" }));
    expect(decode({ expression: "\n1+1\n" })).toEqual(Exit.succeed({ expression: "1+1" }));
  });

  it("[control:sync-fix-52225-bound] bounds the expression after trimming", () => {
    const expression = "x".repeat(64_000);
    expect(decode({ expression: " " + expression })).toEqual(Exit.succeed({ expression }));
    expect(Exit.isFailure(decode({ expression: expression + "x" }))).toBe(true);
  });
  it("rejects a blank expression", () => {
    expect(Exit.isFailure(decode({ expression: " \n " }))).toBe(true);
  });
});
