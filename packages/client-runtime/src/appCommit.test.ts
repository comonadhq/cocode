import { describe, expect, it } from "vite-plus/test";

import { appCommitUrl } from "./appCommit.ts";

describe("appCommitUrl", () => {
  it("links release commits to the CoCode repository", () => {
    expect(appCommitUrl("a9a24807e9")).toBe(
      "https://github.com/comonadhq/cocode/commit/a9a24807e9",
    );
  });
});
