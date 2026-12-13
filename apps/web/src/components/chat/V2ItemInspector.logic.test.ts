import { expect, it } from "vite-plus/test";

import { fileChangeInspectorPath, formatFileChangeLine } from "./V2ItemInspector.logic";

it("names both sides of a renamed file relative to the workspace", () => {
  expect(
    formatFileChangeLine(
      { operation: "update", path: "/repo/src/new-name.ts", oldPath: "/repo/src/old-name.ts" },
      "/repo",
    ),
  ).toBe("update repo/src/old-name.ts → repo/src/new-name.ts");
});

it("[control:sync-fix-53252] omits the path only when the edit label names it and details remain", () => {
  const path = "/repo/src/name.ts";
  expect(fileChangeInspectorPath(path, "/repo", path, true)).toBeNull();
  expect(fileChangeInspectorPath(path, "/repo", "repo/src/name.ts", true)).toBeNull();
  expect(fileChangeInspectorPath(path, "/repo", "src\\name.ts", true)).toBeNull();
  expect(fileChangeInspectorPath(path, "/repo", "name.ts", false)).toBe("repo/src/name.ts");
  expect(fileChangeInspectorPath(path, "/repo", "ame.ts", true)).toBe("repo/src/name.ts");
  expect(fileChangeInspectorPath(path, "/repo", undefined, true)).toBe("repo/src/name.ts");
  expect(fileChangeInspectorPath(path, "/repo", "src/name.ts +1 more", true)).toBe(
    "repo/src/name.ts",
  );
});
