import { sourceControlClients } from "@cocode/client-runtime/source-control-clients";
import { describe, expect, it } from "vite-plus/test";
import {
  allowedMergeMethods,
  canPerformPullRequestAction,
  mergeUnavailableReason,
  resolveMergeMethod,
} from "./pullRequestActions";

const GITHUB = sourceControlClients.get("github").changeRequest;

import type { PullRequestAction } from "@cocode/contracts";

const ALL_PR_ACTIONS: readonly PullRequestAction[] = [
  "merge",
  "ready",
  "draft",
  "update-branch",
  "enable-auto-merge",
  "disable-auto-merge",
  "approve-workflows",
  "close",
  "reopen",
  "revert",
  "delete-branch",
];

type Detail = Parameters<typeof allowedMergeMethods>[0];

function detail(overrides: Partial<Detail> = {}): Detail {
  return {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    autoMergeEnabled: false,
    capabilities: {
      actions: ALL_PR_ACTIONS,
      mergeMethods: ["merge", "squash", "rebase"],
      updateMethods: ["merge", "rebase"],
    },
    viewerPermissions: { actions: ALL_PR_ACTIONS, updateMethods: ["merge"] },
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    ...overrides,
  };
}

describe("mobile pull request actions", () => {
  it("requires both provider support and account permission", () => {
    expect(
      canPerformPullRequestAction(detail({ viewerPermissions: { actions: [] } }), "merge"),
    ).toBe(false);
    expect(
      canPerformPullRequestAction(
        detail({ capabilities: { actions: [], mergeMethods: ["merge"] } }),
        "merge",
      ),
    ).toBe(false);
    expect(mergeUnavailableReason(detail(), false, GITHUB)).toContain("read-only");
    const queued = detail({
      autoMergeEnabled: true,
      mergeQueue: { id: "Q_1", position: 1, state: "queued" },
    });
    expect(allowedMergeMethods(queued)).toEqual([]);
    expect(canPerformPullRequestAction(queued, "disable-auto-merge")).toBe(true);
  });

  it("picks the chosen, project default, then last used merge method the repository allows", () => {
    const pr = detail();
    expect(resolveMergeMethod(pr, null, "merge", "squash")).toBe("merge");
    expect(resolveMergeMethod(pr, "squash", "merge", "merge")).toBe("squash");
    expect(resolveMergeMethod(pr, null, "rebase", "merge")).toBe("merge");
    expect(resolveMergeMethod(pr, null, null, undefined)).toBe("squash");
    expect(
      resolveMergeMethod(
        detail({ mergeCapabilities: { merge: true, squash: false, rebase: false } }),
        null,
        null,
        "rebase",
      ),
    ).toBe("merge");
  });
});
