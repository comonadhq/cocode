import {
  EnvironmentId,
  ProjectId,
  RepositoryIdentity,
  SourceControlProviderKind,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveIssueLinkTarget } from "./issueLinks.ts";

const project = (id: string, owner: string, name: string, host = "github.com") => ({
  id: ProjectId.make(id),
  environmentId: EnvironmentId.make("env"),
  repositoryIdentity: RepositoryIdentity.make({
    canonicalKey: `${host}/${owner}/${name}`,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://${host}/${owner}/${name}.git`,
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: `${owner}/${name}`,
    owner,
    name,
  }),
});

describe("resolveIssueLinkTarget", () => {
  const projects = [project("p1", "acme", "api"), project("p2", "acme", "web")];

  it.each([
    {
      name: "reads an issue through the project bound to its repository",
      url: "https://github.com/acme/web/issues/7",
      expected: { projectId: "p2", scope: "acme/web", key: "7" },
    },
    {
      name: "lends a project on the same host to a repository no project is bound to",
      url: "https://github.com/other/repo/issues/9",
      expected: { projectId: "p1", scope: "other/repo", key: "9" },
    },
  ])("$name", ({ url, expected }) => {
    const target = resolveIssueLinkTarget({ url, projects });
    expect(target?.ref).toMatchObject({ tracker: "github", host: "github.com", ...expected });
  });

  it("prefers the project bound to the link's own port over one on the bare hostname", () => {
    const target = resolveIssueLinkTarget({
      url: "https://github.example.com:8443/acme/web/issues/7",
      projects: [
        project("bare", "acme", "web", "github.example.com"),
        project("ported", "acme", "web", "github.example.com:8443"),
      ],
    });
    expect(target?.ref.projectId).toBe("ported");
  });

  it.each([
    "https://github.com.evil.example/acme/web/issues/7",
    "https://github.com/acme/web/pull/7",
  ])("leaves %s an ordinary link", (url) => {
    expect(resolveIssueLinkTarget({ url, projects })).toBeNull();
  });
});
