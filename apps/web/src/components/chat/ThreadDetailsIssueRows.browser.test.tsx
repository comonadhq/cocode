import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
  type ThreadIssueLink,
} from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ThreadDetailsIssueRows } from "./ThreadDetailsIssueRows";

vi.mock(import("~/state/issues"), () => ({ useLinkedIssueDetail: () => null }));
vi.mock(import("~/state/entities"), () => ({ useServerConfigs: () => new Map() }));

it("[control:sync-fix-54072] lays a right-to-left linked issue title out right to left", async () => {
  const title = "إصلاح تحميل الصور في صفحة الإعدادات (v2)";
  const link = {
    tracker: IssueTrackerKind.make("github"),
    host: "github.com",
    scope: "owner/repo",
    key: "7",
    projectId: ProjectId.make("project"),
    url: "https://github.com/owner/repo/issues/7",
    source: "manual",
    linkedAt: "2026-12-01T00:00:00.000Z",
    displayKey: "#7",
    title,
  } satisfies ThreadIssueLink;
  await using screen = await render(
    <ThreadDetailsIssueRows
      links={[link]}
      threadRef={{
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
      }}
    />,
  );
  const label = screen.getByText(title, { exact: true });
  await expect.element(label).toBeVisible();
  expect(getComputedStyle(label.element()).direction).toBe("rtl");
});
