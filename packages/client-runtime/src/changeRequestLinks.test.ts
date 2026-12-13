import {
  EnvironmentId,
  ProjectId,
  type RepositoryIdentity,
  SourceControlProviderKind,
} from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findProjectOnChangeRequestHost,
  projectChangeRequestUrl,
  resolveChangeRequestLinkTarget,
  resolvePullRequestSearchTarget,
  resolvePullRequestPreviewTarget,
} from "./changeRequestLinks.ts";

describe("findProjectOnChangeRequestHost", () => {
  const project = (id: string, identity: Record<string, unknown>) =>
    ({ id, repositoryIdentity: identity }) as never;
  const frontend = project("frontend", {
    canonicalKey: "github.com/acme/frontend",
    provider: "github",
    owner: "acme",
    name: "frontend",
  });
  const backend = project("backend", {
    canonicalKey: "github.com/acme/backend",
    provider: "github",
    owner: "acme",
    name: "backend",
  });

  it("prefers the project checked out from the link's own repository", () => {
    expect(
      findProjectOnChangeRequestHost([frontend, backend], {
        host: "github.com",
        repository: "acme/backend",
        number: 7,
      }),
    ).toBe(backend);
  });
});

describe("resolveChangeRequestLinkTarget", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const project = (id: string, environmentId: EnvironmentId, canonicalKey: string) => ({
    id: ProjectId.make(id),
    environmentId,
    repositoryIdentity: {
      canonicalKey,
      provider: SourceControlProviderKind.make(
        canonicalKey.startsWith("git.cafe") ? "gitcafe" : "github",
      ),
      displayName: canonicalKey.split("/").slice(1).join("/"),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
    } satisfies RepositoryIdentity,
  });
  const mirrored = project("mirrored", local, "git.cafe/acme/app");
  const sibling = project("sibling", local, "github.com/acme/tools");
  const elsewhere = project("elsewhere", remote, "github.com/acme/app");
  const projects = [mirrored, sibling, elsewhere];
  const loaded = () => true;
  const url = "https://github.com/acme/app/pull/7";

  it("[control:sync-link-53159] opens a pasted link at its anchor in the scoped environment without changing its repository", () => {
    const query = `${url}#issuecomment-123`;
    const scope = { projects, configLoaded: loaded, environmentId: local };
    expect(resolvePullRequestSearchTarget(`  ${query}  `, scope)).toEqual({
      environmentId: local,
      projectId: sibling.id,
      host: "github.com",
      repository: "acme/app",
      number: 7,
      url: query,
      revealUrl: query,
    });
    expect(resolvePullRequestSearchTarget(url, { projects, configLoaded: loaded })).toEqual({
      environmentId: remote,
      projectId: elsewhere.id,
      host: "github.com",
      repository: "acme/app",
      number: 7,
      url,
    });
    expect(resolvePullRequestSearchTarget(url, { ...scope, configLoaded: () => false })).toBeNull();
    for (const text of [
      "#7",
      "label:bug",
      "https://github.com/acme/app/issues/7",
      "https://other.test/acme/app/pull/7",
    ]) {
      expect(resolvePullRequestSearchTarget(text, scope)).toBeNull();
    }
  });

  it("keeps equal repository names on different server ports separate in search", () => {
    const onPort = (port: number) => {
      const candidate = project(String(port), local, "github.example.test/acme/app");
      return {
        ...candidate,
        repositoryIdentity: {
          ...candidate.repositoryIdentity,
          locator: {
            ...candidate.repositoryIdentity.locator,
            remoteUrl: `https://github.example.test:${port}/acme/app.git`,
          },
        },
      };
    };
    const scope = { projects: [onPort(8443), onPort(9443)], configLoaded: loaded };
    const query = "https://github.example.test:9443/acme/app/pull/7";
    expect(resolvePullRequestSearchTarget(query, scope)).toEqual({
      environmentId: local,
      projectId: "9443",
      host: "github.example.test:9443",
      repository: "acme/app",
      number: 7,
      url: query,
    });
    expect(
      resolvePullRequestSearchTarget("https://github.example.test/acme/app/pull/7", scope),
    ).toBeNull();
  });

  it("lets the selected folder project resolve a tracked repository on its own server", () => {
    const folder = {
      id: ProjectId.make("folder"),
      environmentId: local,
      repositoryIdentity: null,
      trackedFolders: [{ name: "app", path: "/workspace/app" }],
    };
    const scope = { projects: [folder, elsewhere], configLoaded: loaded, environmentId: local };
    expect(resolvePullRequestSearchTarget(url, { ...scope, projectId: folder.id })).toEqual({
      environmentId: local,
      projectId: folder.id,
      host: "github.com",
      repository: "acme/app",
      number: 7,
      url,
    });
    expect(resolvePullRequestSearchTarget(url, scope)).toBeNull();
  });

  it("opens a mirror's link in its own environment under a project on the link's host", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        environmentId: local,
        projectId: mirrored.id,
        lendHostProject: true,
      }),
    ).toEqual({ project: sibling, host: "github.com", repository: "acme/app", number: 7 });
  });

  it("finds the checked-out repository in any environment that reads change requests", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        primaryEnvironmentId: local,
        lendHostProject: false,
      })?.project,
    ).toBe(elsewhere);
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: (environmentId) => environmentId !== remote,
        lendHostProject: false,
      }),
    ).toBeNull();
  });
});

describe("resolvePullRequestPreviewTarget", () => {
  const environmentId = EnvironmentId.make("env-1");
  const project = {
    id: ProjectId.make("project-1"),
    environmentId,
    repositoryIdentity: {
      canonicalKey: "github.com/acme/web",
      provider: SourceControlProviderKind.make("github"),
      displayName: "acme/web",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/web" },
    } satisfies RepositoryIdentity,
  };

  it("previews a pull request only under the project that holds its repository", () => {
    const target = (url: string) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [project],
        pullRequestsEnabled: true,
        url,
      });
    expect(target("https://github.com/acme/web/pull/7")).toEqual({
      environmentId,
      input: { projectId: project.id, host: "github.com", repository: "acme/web", number: 7 },
    });
    expect(target("https://github.com/acme/other/pull/7")).toBeNull();
  });

  it("[control:sync-fix-51273] previews a pull request under the link's own multi-repo folder project, which has no remote", () => {
    const folder = { id: ProjectId.make("folder"), environmentId, repositoryIdentity: null };
    const target = (projectId: ProjectId | undefined) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [folder],
        pullRequestsEnabled: true,
        url: "https://github.com/acme/other/pull/7",
        projectId,
      });
    expect(target(folder.id)).toEqual({
      environmentId,
      input: { projectId: folder.id, host: "github.com", repository: "acme/other", number: 7 },
    });
    expect(target(undefined)).toBeNull();
    expect(target(project.id)).toBeNull();
    const input = {
      environmentId,
      pullRequestsEnabled: true,
      projectId: folder.id,
      url: "https://github.com/acme/web/pull/7",
    };
    expect(
      resolvePullRequestPreviewTarget({ ...input, projects: [folder, project] })?.input.projectId,
    ).toBe(project.id);
    expect(
      resolvePullRequestPreviewTarget({
        ...input,
        projects: [{ ...folder, environmentId: EnvironmentId.make("other") }],
      }),
    ).toBeNull();
    expect(
      resolvePullRequestPreviewTarget({ ...input, projects: [folder], pullRequestsEnabled: false }),
    ).toBeNull();
  });
});

describe("projectChangeRequestUrl", () => {
  const identity = (provider: string): RepositoryIdentity => ({
    canonicalKey: "github.com/acme/default",
    provider: SourceControlProviderKind.make(provider),
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/default",
    },
  });

  it("builds the requested repository's URL on the project's host", () => {
    expect(projectChangeRequestUrl(identity("github"), "acme/other", 42)).toBe(
      "https://github.com/acme/other/pull/42",
    );
  });

  it("builds the project's own Azure repository from its full path, not its short selector", () => {
    const azure: RepositoryIdentity = {
      canonicalKey: "dev.azure.com/org/project/_git/web",
      provider: SourceControlProviderKind.make("azure-devops"),
      owner: "org",
      name: "web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://dev.azure.com/org/project/_git/web",
      },
    };
    expect(projectChangeRequestUrl(azure, "web", 42)).toBe(
      "https://dev.azure.com/org/project/_git/web/pullrequest/42",
    );
  });
});
