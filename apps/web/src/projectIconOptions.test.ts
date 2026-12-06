import { describe, expect, it } from "vite-plus/test";
import { isValidProjectMonogram } from "./projectIconOptions";

describe("projectIconOptions", () => {
  it("allows monograms of at most two characters", () => {
    for (const [text, valid] of [
      ["T", true],
      ["C3", true],
      ["E\u0301E\u0301", true],
      ["ABC", false],
    ] as const) {
      expect(isValidProjectMonogram(text), text).toBe(valid);
    }
  });
});
