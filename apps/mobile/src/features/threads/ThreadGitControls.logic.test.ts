import { expect, it } from "vite-plus/test";

import { compactMenuBranchLabel } from "./ThreadGitControls.logic";

it("keeps combining marks with their letter at both cuts of a long branch name", () => {
  expect(compactMenuBranchLabel("ab/परीक्षणशाखाबदलावनयापेजसंपादकमनक")).toBe("ab/परीक्षणशा…जसंपादकमनक");
  expect(compactMenuBranchLabel("ab/abcdefghe\u0301-ijklmnopqrstuvwxyz")).toBe(
    "ab/abcdefgh…pqrstuvwxyz",
  );
  expect(compactMenuBranchLabel("ab/abcdefgha\u0302\u0309\u0301pqrstuvwxy")).toBe(
    "ab/abcdefgh…pqrstuvwxy",
  );
});
