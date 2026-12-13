import { describe, expect, it } from "vite-plus/test";
import { isValidProjectMonogram } from "./projectIconOptions";

describe("projectIconOptions", () => {
  it("[control:sync-monogram-50730] allows monograms of at most two characters", () => {
    for (const [text, valid] of [
      ["T", true],
      ["C3", true],
      ["E\u0301E\u0301", true],
      ["ಕ್ಷಕ್ಷ", true],
      ["ಕ್ಷಕ್ಷಕ", false],
      ["ကားခါ", true],
      ["ทำง".normalize("NFKC"), true],
      ["ABC", false],
    ] as const) {
      expect(isValidProjectMonogram(text), text).toBe(valid);
    }
  });
});
