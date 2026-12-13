import { describe, expect, it } from "vite-plus/test";

import { splitForMiddleTruncate } from "./middle-truncate";

describe("splitForMiddleTruncate", () => {
  it("keeps a short last path segment whole", () => {
    expect(splitForMiddleTruncate("feature/ui-polish")).toEqual({
      head: "feature/",
      tail: "ui-polish",
    });
  });

  it("keeps combining marks with their base letter", () => {
    expect(splitForMiddleTruncate("cocode/abcdefghijklmnopqrstuvwxye\u0301abcdefghi")?.tail).toBe(
      "e\u0301abcdefghi",
    );
    expect(splitForMiddleTruncate("cocode/परीक्षणशाखानयापेजबदलावक")?.tail).toBe("यापेजबदलावक");
  });

  it("[control:sync-fix-52689] never cuts inside a grapheme cluster", () => {
    expect(splitForMiddleTruncate("readme-file-👨‍👩‍👧", 2)).toEqual({
      head: "readme-file-",
      tail: "👨‍👩‍👧",
    });
    expect(splitForMiddleTruncate("thumbs-up-👍🏽", 1)).toEqual({
      head: "thumbs-up-",
      tail: "👍🏽",
    });
    expect(splitForMiddleTruncate("report-🇨🇦", 1)).toEqual({ head: "report-", tail: "🇨🇦" });
    expect(splitForMiddleTruncate("👨‍👩‍👧‍👦", 2)).toBeNull();
  });
});
