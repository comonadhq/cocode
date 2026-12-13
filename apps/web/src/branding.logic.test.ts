import { expect, it } from "vite-plus/test";
import { resolveWindowTitle } from "./branding.logic";

it("[control:sync-fix-50758] omits the scratch directory name from tab and accessible window titles", () => {
  const tab = {
    appDisplayName: "CoCode",
    project: { title: "scratch-0384", isScratch: true },
    threadTitle: "Ideas",
    desktop: false,
  };
  expect(resolveWindowTitle({ ...tab, project: null })).toBe("Ideas - CoCode");
  expect(resolveWindowTitle({ ...tab, project: { title: "Book", isScratch: false } })).toBe(
    "Book / Ideas - CoCode",
  );
  expect(resolveWindowTitle(tab)).toBe("No project / Ideas - CoCode");
  expect(
    resolveWindowTitle({ ...tab, desktop: true, screenReader: { threadStatus: "Ready" } }),
  ).toBe("Ready: Ideas - No project");
});
