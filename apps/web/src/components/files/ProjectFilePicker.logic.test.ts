import { assert, describe, it } from "vite-plus/test";

import { getProjectFilePickerMatches } from "./ProjectFilePicker.logic";

function pathsForQuery(entries: Parameters<typeof getProjectFilePickerMatches>[0], query: string) {
  return getProjectFilePickerMatches(entries, query).map(({ name, path }) => ({ name, path }));
}

describe("getProjectFilePickerMatches", () => {
  it("matches ordered characters while allowing skipped characters", () => {
    const fuzzyEntries = [
      { kind: "file", path: "src/TestFlags.tsx" },
      { kind: "file", path: "src/SubtestFlow.tsx" },
      { kind: "file", path: "src/useSubtestFlags.ts" },
      {
        kind: "file",
        path: "src/useSubtestFlags/useTabActivity.ts",
      },
    ] as const;

    assert.deepEqual(
      pathsForQuery(fuzzyEntries, "testf").map(({ name }) => name),
      ["TestFlags.tsx", "SubtestFlow.tsx", "useSubtestFlags.ts", "useTabActivity.ts"],
    );
    assert.deepEqual(getProjectFilePickerMatches(fuzzyEntries, "tsfl")[0], {
      name: "TestFlags.tsx",
      nameMatchIndices: [0, 2, 4, 5],
      path: "src/TestFlags.tsx",
      pathMatchIndices: [4, 6, 8, 9],
    });
  });
  it("[control:sync-fix-50559] highlights the source characters of accented and unaccented file names", () => {
    const query = (name: string, text: string) =>
      getProjectFilePickerMatches([{ kind: "file", path: `src/${name}` }], text)[0];
    assert.deepEqual(query("Cafe\u0301.md", "cafe"), {
      name: "Cafe\u0301.md",
      path: "src/Cafe\u0301.md",
      nameMatchIndices: [0, 1, 2, 3, 4],
      pathMatchIndices: [2, 5, 6, 7, 8],
    });
    assert.deepEqual(query("Résumé", "resume")?.nameMatchIndices, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(query("Resume", "RÉSUMÉ")?.nameMatchIndices, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(query("กา", "กิ")?.nameMatchIndices, []);
  });
});
