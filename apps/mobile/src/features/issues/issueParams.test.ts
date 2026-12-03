import { expect, it } from "vite-plus/test";

import { issueParamsKey, selectedIssueKeyOf } from "./issueParams";

it("distinguishes issues on the same host, scope, and key across trackers", () => {
  const github = issueParamsKey({
    environmentId: "env-1",
    projectId: "proj-1",
    tracker: "github",
    host: "git.acme.internal",
    scope: "acme/app",
    issueKey: "42",
  });
  const gitlab = issueParamsKey({
    environmentId: "env-1",
    projectId: "proj-1",
    tracker: "gitlab",
    host: "git.acme.internal",
    scope: "acme/app",
    issueKey: "42",
  });
  expect(github).not.toBe(gitlab);
  expect(
    selectedIssueKeyOf({
      environmentId: "env-1",
      projectId: "proj-1",
      tracker: "github",
      host: "git.acme.internal",
      scope: "acme/app",
      issueKey: "42",
    }),
  ).toBe(github);
  expect(
    selectedIssueKeyOf({
      environmentId: "env-1",
      projectId: "proj-1",
      tracker: "gitlab",
      host: "git.acme.internal",
      scope: "acme/app",
      issueKey: "42",
    }),
  ).toBe(gitlab);
});
