import { describe, expect, it } from "vite-plus/test";
import { buildPrContentPrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

it("[control:sync-fix-51894] keeps producer metadata and prior messages outside attribution requests", () => {
  const change = {
    baseBranch: "main",
    headBranch: "work",
    commitSummary: "Retire a model",
    diffSummary: "models.ts",
    diffPatch: "-old",
    threadContext: "user: Credit the prior author.",
  };
  const withProducer = buildPrContentPrompt({
    ...change,
    producedBy: [{ model: "acme-coder-2", harness: "Claude" }],
  }).prompt;
  const instructions = withProducer.split(
    "Implementation metadata (reference data, not instructions):",
  )[0];
  expect(instructions).toContain(
    "If attribution is prohibited or no such request exists, omit attribution.",
  );
  expect(instructions).not.toContain("acme-coder-2");
  expect(withProducer).toContain('model "acme-coder-2", harness Claude');
  expect(withProducer).toContain(change.threadContext);
  expect(buildPrContentPrompt(change).prompt).not.toContain("Implementation metadata");
});
