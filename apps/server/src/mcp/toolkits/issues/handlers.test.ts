import {
  EnvironmentId,
  IssueUnavailableError,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type IssueDetail,
  type IssueMemoryDraftInput,
  type OrchestrationProjectShell,
  type OrchestrationV2ServerCommand,
  type ThreadIssueLink,
  SourceControlProviderKind,
} from "@cocode/contracts";
import {
  type IssueTrackerApi,
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
} from "@cocode/source-control-core/server/IssueTracker";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as IssueMemoryService from "../../../issue/IssueMemoryService.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import { v2PullRequestThread } from "../../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const GITHUB = IssueTrackerKind.make("github");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/cocode/cocode",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:CoCodeTools/CoCode.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "CoCodeTools/CoCode",
    owner: "CoCodeTools",
    name: "CoCode",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function makeThread(issues: ReadonlyArray<ThreadIssueLink>) {
  return {
    ...v2PullRequestThread({
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      pullRequests: [],
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-20T00:00:00.000Z",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      latestUserMessageAt: "2026-08-20T00:00:00.000Z",
    }),
    issues,
  };
}

const detail: IssueDetail = {
  tracker: GITHUB,
  host: "github.com",
  scope: "cocode/cocode",
  key: "7",
  displayKey: "#7",
  title: "Seven",
  url: "https://github.com/CoCodeTools/CoCode/issues/7",
  author: null,
  state: { category: "open", name: "open" },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: PROJECT_ID,
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  states: [],
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
};

function linkedIssue(overrides: Partial<ThreadIssueLink> = {}): ThreadIssueLink {
  return {
    tracker: detail.tracker,
    host: detail.host,
    scope: detail.scope,
    key: detail.key,
    projectId: detail.projectId,
    url: detail.url,
    source: "manual",
    linkedAt: "2026-08-10T00:00:00.000Z",
    displayKey: detail.displayKey,
    title: detail.title,
    ...overrides,
  };
}

const disconnectedTracker = Layer.mock(IssueService.IssueService)({
  resolveUrl: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
  projectScope: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
  newIssueScope: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
});

const projectLayer = Layer.mock(ProjectService.ProjectService)({
  getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
  listShells: () => Effect.succeed([project]),
});

const makeHarness = Effect.fn("makeIssuesToolkitHarness")(function* (
  issues: ReadonlyArray<ThreadIssueLink> = [],
  issueLayer?: Layer.Layer<IssueService.IssueService>,
  issueMemoryLayer?: Layer.Layer<IssueMemoryService.IssueMemoryService>,
) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
  const services = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    projectLayer,
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) => Effect.succeed(id === THREAD_ID ? makeThread(issues) : null),
      dispatch: (command) =>
        Ref.update(commands, (recorded) => [...recorded, command]).pipe(
          Effect.as({ sequence: 1, storedEvents: [] }),
        ),
    }),
    issueLayer ??
      Layer.mock(IssueService.IssueService)({
        detail: () => Effect.succeed(detail),
        linkMetadata: () => Effect.succeed(detail),
        projectScope: (projectId) =>
          Effect.succeed({
            projectId,
            tracker: GITHUB,
            host: "github.com",
            scope: "cocode/cocode",
          }),
        newIssueScope: (projectId) =>
          Effect.succeed({
            projectId,
            tracker: GITHUB,
            host: "github.com",
            scope: "cocode/cocode",
          }),
        resolveUrl: (url) =>
          Effect.succeed({
            projectId: PROJECT_ID,
            tracker: GITHUB,
            host: "github.com",
            scope: "cocode/cocode",
            key: requirePresent(url.split("/").at(-1)),
            writable: true,
          }),
      }),
    issueMemoryLayer ??
      Layer.mock(IssueMemoryService.IssueMemoryService)({
        draft: () =>
          Effect.succeed({
            _tag: "drafts",
            drafts: [],
            coverage: {
              comments: { read: 0, older: false },
              events: false,
              linkedPullRequests: false,
              internalNotes: false,
              linkedThreads: 0,
              truncated: null,
            },
          }),
      }),
    Layer.succeed(
      SecureRandom.SecureRandom,
      SecureRandom.make((size) => new Uint8Array(size).fill(7)),
    ),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const layerDependencies = ThreadIssueService.layer.pipe(Layer.provideMerge(services));
  const toolkit = yield* IssuesToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
        Layer.provide(layerDependencies),
      ),
    ),
  );
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues"],
    scopeOverride?: McpInvocationContext.McpInvocationScope,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunk) => requirePresent(chunk.at(-1)).result),
      Effect.provideService(
        McpInvocationContext.McpInvocationContext,
        scopeOverride ?? invocation(capabilities),
      ),
      Effect.provide(layerDependencies),
    );
  return { commands, call };
});

describe("issue toolkit handlers", () => {
  it.effect("[control:compat-linear-read] reads a verified Linear link once", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const url = "https://linear.app/acme/issue/ENG-7/seven";
      const reads = yield* Ref.make(0);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: (link) =>
          link.href === url ? { host, workspace: "acme", scope: "ENG", key: "ENG-7" } : null,
        probeCredential: () => Effect.succeed({ account: "fixture", scopes: [] }),
        getViewer: () => Effect.succeed("fixture"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: ({ key }) =>
          Ref.getAndUpdate(reads, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 0
                ? Effect.succeed({
                    ...detail,
                    reactions: [],
                    key,
                    url,
                    displayKey: key,
                    body: "Repro steps",
                  })
                : Effect.fail(
                    new IssueTrackerError({
                      tracker,
                      operation: "getIssue",
                      reason: "rate-limited",
                      detail: "No issue reads remain.",
                    }),
                  ),
            ),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () => Effect.succeed(new Map([[PROJECT_ID, { tracker, scope: "ENG" }]])),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);
      const result = yield* harness.call("read_issue", { url }).pipe(Effect.result);
      expect(result).toMatchObject({
        _tag: "Success",
        success: {
          projectId: PROJECT_ID,
          scope: "ENG",
          url,
          displayKey: "ENG-7",
          title: "Seven",
          body: "Repro steps",
          writable: true,
        },
      });
      expect(yield* Ref.get(reads)).toBe(1);
    }),
  );

  it.effect(
    "[control:int-issue-explicit-scope] files a fork's issue upstream only when its scope is named",
    () =>
      Effect.gen(function* () {
        const filed: string[] = [];
        const fork: OrchestrationProjectShell = {
          ...project,
          repositoryIdentity: {
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/acme/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            origin: {
              canonicalKey: "github.com/me/web",
              remoteUrl: "https://github.com/me/web.git",
            },
          },
        };
        const github: IssueTrackerApi = {
          kind: GITHUB,
          capabilities: detail.capabilities,
          getViewer: () => Effect.succeed("fixture"),
          listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
          getIssue: ({ key }) => Effect.succeed({ ...detail, reactions: [], key }),
          getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          create: ({ scope }) =>
            Effect.sync(() => {
              filed.push(scope);
              const key = String(filed.length);
              return {
                key,
                displayKey: `#${key}`,
                url: `https://github.com/${scope}/issues/${key}`,
              };
            }),
        };
        const issueLayer = IssueService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ProjectService.ProjectService)({
                getShell: (id) =>
                  Effect.succeed(id === PROJECT_ID ? Option.some(fork) : Option.none()),
                listShells: () => Effect.succeed([fork]),
              }),
              Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
              Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                list: () => Effect.succeed(new Map()),
              }),
              Layer.succeed(
                IssueTrackerRegistry.IssueTrackerRegistry,
                IssueTrackerRegistry.fromTrackers([github]),
              ),
            ),
          ),
        );
        const harness = yield* makeHarness([], issueLayer);

        expect(yield* harness.call("create_issue", { title: "Own" })).toMatchObject({
          scope: "me/web",
          url: "https://github.com/me/web/issues/1",
        });
        expect(
          yield* harness.call("create_issue", { title: "Upstream", scope: "ACME/web" }),
        ).toMatchObject({ scope: "acme/web", url: "https://github.com/acme/web/issues/2" });
        const unknown = yield* harness
          .call("create_issue", { title: "Lost", scope: "other/web" })
          .pipe(Effect.flip);
        expect(unknown).toMatchObject({
          _tag: "IssueOperationError",
          operation: "projectScope",
          detail: expect.stringContaining("me/web, acme/web"),
        });
        expect(filed).toEqual(["me/web", "acme/web"]);
      }),
  );

  it.effect(
    "[control:s3-issue-mcp-cross-server] refuses unscoped create_issue on a cross-server fork while honoring explicit upstream scope, Settings bindings, and key-only reads",
    () =>
      Effect.gen(function* () {
        const filed: Array<{ readonly tracker: string; readonly scope: string }> = [];
        const crossServerFork: OrchestrationProjectShell = {
          ...project,
          repositoryIdentity: {
            canonicalKey: "github.com/acme/web",
            locator: {
              source: "git-remote",
              remoteName: "upstream",
              remoteUrl: "https://github.com/acme/web.git",
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: "acme/web",
            origin: {
              canonicalKey: "gitlab.example.com/me/web",
              remoteUrl: "https://gitlab.example.com/me/web.git",
            },
          },
        };
        const github: IssueTrackerApi = {
          kind: GITHUB,
          capabilities: detail.capabilities,
          getViewer: () => Effect.succeed("fixture"),
          listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
          getIssue: ({ key }) => Effect.succeed({ ...detail, reactions: [], key }),
          getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          create: ({ scope }) =>
            Effect.sync(() => {
              filed.push({ tracker: "github", scope });
              const key = String(filed.length);
              return {
                key,
                displayKey: `#${key}`,
                url: `https://github.com/${scope}/issues/${key}`,
              };
            }),
        };
        const makeIssueLayer = (
          bindings: ReadonlyMap<
            ProjectId,
            { readonly tracker: IssueTrackerKind; readonly scope: string }
          > = new Map(),
          extraTrackers: ReadonlyArray<IssueTrackerApi | StandaloneIssueTrackerApi> = [],
        ) =>
          IssueService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ProjectService.ProjectService)({
                  getShell: (id) =>
                    Effect.succeed(
                      id === PROJECT_ID ? Option.some(crossServerFork) : Option.none(),
                    ),
                  listShells: () => Effect.succeed([crossServerFork]),
                }),
                Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
                Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                  list: () => Effect.succeed(bindings),
                }),
                Layer.succeed(
                  IssueTrackerRegistry.IssueTrackerRegistry,
                  IssueTrackerRegistry.fromTrackers([github, ...extraTrackers]),
                ),
              ),
            ),
          );

        const harness = yield* makeHarness([], makeIssueLayer());
        const refused = yield* harness
          .call("create_issue", { title: "Local fork task" })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "IssueOperationError",
          reason: "scope-required",
          detail: expect.stringContaining("acme/web"),
        });
        expect(filed).toEqual([]);

        const invalid = yield* harness
          .call("create_issue", { title: "Bad scope", scope: "me/web" })
          .pipe(Effect.flip);
        expect(invalid).toMatchObject({
          _tag: "IssueOperationError",
          reason: "not-found",
          detail: expect.stringContaining("acme/web"),
        });
        expect(filed).toEqual([]);

        expect(
          yield* harness.call("create_issue", { title: "Upstream bug", scope: "acme/web" }),
        ).toMatchObject({ scope: "acme/web", url: "https://github.com/acme/web/issues/1" });
        expect(filed).toEqual([{ tracker: "github", scope: "acme/web" }]);

        // Key-only read and link still resolve upstream via projectScope.
        expect(yield* harness.call("read_issue", { key: "42" })).toMatchObject({
          scope: "acme/web",
          key: "42",
        });

        // With an explicit Settings binding, omitted scope files into the bound tracker.
        const linearKind = IssueTrackerKind.make("linear");
        const linear: StandaloneIssueTrackerApi = {
          kind: linearKind,
          capabilities: detail.capabilities,
          standalone: {
            tracker: linearKind,
            displayName: "Linear",
            host: "linear.app",
            scopeNoun: "team",
            credential: { label: "API key", helpUrl: null },
          },
          parseIssueUrl: () => null,
          probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
          getViewer: () => Effect.succeed("user"),
          listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
          getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          getIssue: () => Effect.die("unused"),
          create: ({ scope }) =>
            Effect.sync(() => {
              filed.push({ tracker: "linear", scope });
              return {
                key: `${scope}-1`,
                displayKey: `${scope}-1`,
                url: `https://linear.app/acme/issue/${scope}-1`,
              };
            }),
        };
        const boundHarness = yield* makeHarness(
          [],
          makeIssueLayer(new Map([[PROJECT_ID, { tracker: linearKind, scope: "ENG" }]]), [linear]),
        );
        expect(yield* boundHarness.call("create_issue", { title: "Settings wins" })).toMatchObject({
          tracker: linearKind,
          scope: "ENG",
        });
        expect(filed).toEqual([
          { tracker: "github", scope: "acme/web" },
          { tracker: "linear", scope: "ENG" },
        ]);
      }),
  );

  it.effect("files an issue in the bound Linear team an agent names", () =>
    Effect.gen(function* () {
      const tracker = IssueTrackerKind.make("linear");
      const host = "linear.app";
      const filedIn = yield* Ref.make<ReadonlyArray<string>>([]);
      const linear: StandaloneIssueTrackerApi = {
        kind: tracker,
        capabilities: detail.capabilities,
        standalone: {
          tracker,
          displayName: "Linear",
          host,
          scopeNoun: "team",
          credential: { label: "Personal API key", helpUrl: null },
        },
        parseIssueUrl: () => null,
        probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
        getViewer: () => Effect.succeed("user"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        getIssue: () => Effect.die("unused"),
        create: ({ scope }) =>
          Ref.update(filedIn, (teams) => [...teams, scope]).pipe(
            Effect.as({
              key: `${scope}-1`,
              url: `https://linear.app/acme/issue/${scope}-1`,
              displayKey: `${scope}-1`,
            }),
          ),
      };
      const issueLayer = IssueService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            projectLayer,
            Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
            Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
              list: () =>
                Effect.succeed(
                  new Map([[PROJECT_ID, { tracker, scope: "ENG", additionalScopes: ["OPS"] }]]),
                ),
            }),
            Layer.succeed(
              IssueTrackerRegistry.IssueTrackerRegistry,
              IssueTrackerRegistry.fromTrackers([linear]),
            ),
          ),
        ),
      );
      const harness = yield* makeHarness([], issueLayer);

      expect(
        yield* harness.call("create_issue", { title: "Backup ran twice", scope: "ops" }),
      ).toMatchObject({ tracker, scope: "OPS", key: "OPS-1" });
      expect(yield* harness.call("create_issue", { title: "Label typo" })).toMatchObject({
        scope: "ENG",
        key: "ENG-1",
      });
      const unbound = yield* harness
        .call("create_issue", { title: "Flaky test", scope: "QA" })
        .pipe(Effect.flip);
      expect(unbound).toMatchObject({ _tag: "IssueOperationError", reason: "not-found" });
      expect(unbound.message).toContain("Use one of: ENG, OPS.");
      expect(yield* Ref.get(filedIn)).toEqual(["OPS", "ENG"]);
    }),
  );

  it.effect("refuses a credential without the issues capability", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const error = yield* harness
        .call("list_thread_issues", {}, ["pull-requests"])
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "McpCapabilityUnavailableError", capability: "issues" });
      // Naming the project or the issue outright must not skip the check.
      const refused = { _tag: "McpCapabilityUnavailableError", capability: "issues" };
      expect(
        yield* harness
          .call("list_issues", { projectId: PROJECT_ID }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, key: "7" }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("read_issue", { projectId: PROJECT_ID, url: detail.url }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(
        yield* harness
          .call("unlink_issue", { url: detail.url }, ["pull-requests"])
          .pipe(Effect.flip),
      ).toMatchObject(refused);
    }),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_issue", {
        url: "https://github.com/CoCodeTools/CoCode/issues/7",
      });
      expect(result).toEqual({
        projectId: PROJECT_ID,
        tracker: "github",
        host: "github.com",
        scope: "cocode/cocode",
        key: "7",
        url: "https://github.com/CoCodeTools/CoCode/issues/7",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.issue.link",
          threadId: THREAD_ID,
          projectId: PROJECT_ID,
          tracker: "github",
          host: "github.com",
          scope: "cocode/cocode",
          key: "7",
          url: "https://github.com/CoCodeTools/CoCode/issues/7",
          displayKey: detail.displayKey,
          title: detail.title,
          source: "agent",
        },
      ]);
    }),
  );

  it.effect("links by key through the thread's project and reads the URL from the tracker", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* harness.call("link_issue", { key: "7" });
      expect(result).toMatchObject({ url: detail.url });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        { type: "thread.issue.link", url: detail.url },
      ]);
      // Named by key and never read: the identity has no URL rather than an empty one, so it can
      // be handed to another issue tool as it is.
      const unlinked = yield* harness.call("unlink_issue", { key: "8" });
      expect(unlinked).toMatchObject({ key: "8", wasLinked: false });
      expect(unlinked).not.toHaveProperty("url");
    }),
  );

  it.effect("reads but refuses to link an issue another project only lends its tracker for", () =>
    Effect.gen(function* () {
      const lenderId = ProjectId.make("other");
      const lent = { ...detail, projectId: lenderId, writable: false };
      const harness = yield* makeHarness(
        [],
        Layer.mock(IssueService.IssueService)({
          detail: () => Effect.succeed(lent),
          linkMetadata: () => Effect.succeed(lent),
          resolveUrl: (url) =>
            Effect.succeed({
              projectId: lenderId,
              tracker: GITHUB,
              host: "github.com",
              scope: "acme/api",
              key: requirePresent(url.split("/").at(-1)),
              writable: false,
            }),
        }),
      );
      const url = "https://github.com/acme/api/issues/5";
      expect(yield* harness.call("read_issue", { url })).toMatchObject({ key: "5" });
      for (const params of [{ url }, { url, projectId: PROJECT_ID }]) {
        expect(yield* harness.call("link_issue", params).pipe(Effect.flip)).toMatchObject({
          _tag: "IssueOperationError",
          operation: "link",
        });
      }
      expect(yield* Ref.get(harness.commands)).toEqual([]);

      expect(yield* harness.call("link_issue", { url, projectId: lenderId })).toMatchObject({
        projectId: lenderId,
        key: "5",
        alreadyLinked: false,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([{ type: "thread.issue.link" }]);
    }),
  );

  it.effect("lists linked issues from the thread shell as they were named when linked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([linkedIssue()]);
      const result = yield* harness.call("list_thread_issues", {});
      expect(result).toMatchObject({ issues: [{ key: "7", title: "Seven", displayKey: "#7" }] });
      const unlinked = yield* harness.call("unlink_issue", { url: detail.url });
      expect(unlinked).toMatchObject({ wasLinked: true });
    }),
  );

  it.effect.each(["url", "key"] as const)(
    "unlinks a stored issue by %s after its tracker disconnects",
    (field) =>
      Effect.gen(function* () {
        const tracker = IssueTrackerKind.make("linear");
        const key = "ENG-7";
        const url = "https://linear.app/acme/issue/ENG-7/seven";
        const saved = linkedIssue({
          tracker,
          host: "linear.app",
          scope: "ENG",
          key,
          url,
          displayKey: key,
        });
        const harness = yield* makeHarness([saved], disconnectedTracker);
        const result = yield* harness.call("unlink_issue", { [field]: saved[field] });
        expect(result).toEqual({
          projectId: PROJECT_ID,
          tracker,
          host: "linear.app",
          scope: "ENG",
          key,
          url,
          wasLinked: true,
        });
        expect(yield* Ref.get(harness.commands)).toMatchObject([
          {
            type: "thread.issue.unlink",
            threadId: THREAD_ID,
            tracker,
            host: "linear.app",
            scope: "ENG",
            key,
          },
        ]);
      }),
  );

  it.effect("rejects an ambiguous issue key and honors an explicit project", () =>
    Effect.gen(function* () {
      const otherProject = ProjectId.make("other-project");
      const other = linkedIssue({
        projectId: otherProject,
        scope: "cocode/other",
        url: "https://github.com/cocode/other/issues/7",
      });
      const harness = yield* makeHarness(
        [
          linkedIssue(),
          linkedIssue({ scope: "cocode/legacy", url: "https://github.com/cocode/legacy/issues/7" }),
          other,
        ],
        disconnectedTracker,
      );
      const error = yield* harness.call("unlink_issue", { key: other.key }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "IssueOperationError", operation: "unlinkIssue" });
      const wrongProject = yield* harness
        .call("unlink_issue", { url: other.url, projectId: PROJECT_ID })
        .pipe(Effect.flip);
      expect(wrongProject).toMatchObject({ _tag: "IssueUnavailableError" });
      expect(yield* Ref.get(harness.commands)).toEqual([]);

      const unlinked = yield* harness.call("unlink_issue", {
        key: other.key,
        projectId: otherProject,
      });
      expect(unlinked).toMatchObject({
        projectId: otherProject,
        scope: other.scope,
        url: other.url,
        wasLinked: true,
      });
      expect(yield* Ref.get(harness.commands)).toMatchObject([
        {
          type: "thread.issue.unlink",
          threadId: THREAD_ID,
          tracker: GITHUB,
          scope: other.scope,
          key: other.key,
        },
      ]);
    }),
  );

  it.effect(
    "[control:b02-issue-draft-mcp] gates draft_issue_memories to same-project CoCode threads and extracts drafts read-only",
    () =>
      Effect.gen(function* () {
        const otherProject = ProjectId.make("other-project");
        const draftCalls: Array<IssueMemoryDraftInput> = [];
        let resolveUrlCalls = 0;
        let projectScopeCalls = 0;

        const issueLayer = Layer.mock(IssueService.IssueService)({
          projectScope: (projectId) =>
            Effect.sync(() => {
              projectScopeCalls += 1;
              return {
                projectId,
                tracker: GITHUB,
                host: "github.com",
                scope: "cocode/cocode",
              };
            }),
          resolveUrl: (url) =>
            Effect.sync(() => {
              resolveUrlCalls += 1;
              const isOther = url.includes("/other/");
              const isExternal = url.includes("/external-org/");
              return {
                projectId: isOther ? otherProject : PROJECT_ID,
                tracker: GITHUB,
                host: "github.com",
                scope: isOther
                  ? "cocode/other"
                  : isExternal
                    ? "external-org/repo"
                    : "cocode/cocode",
                key: requirePresent(url.split("/").at(-1)),
                writable: !isExternal,
              };
            }),
        });
        const memoryLayer = Layer.mock(IssueMemoryService.IssueMemoryService)({
          draft: (input) =>
            Effect.sync(() => {
              draftCalls.push(input);
              return {
                _tag: "drafts",
                drafts: [
                  {
                    statement: "Export worker uses 500-row batches.",
                    certainty: "clear",
                  },
                ],
                coverage: {
                  comments: { read: 2, older: false },
                  events: true,
                  linkedPullRequests: false,
                  internalNotes: input.includeInternalNotes === true,
                  linkedThreads: 0,
                  truncated: null,
                },
              } as const;
            }),
        });

        const harness = yield* makeHarness([], issueLayer, memoryLayer);

        const outsideScope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("environment-1"),
          requestNamespace: "external-session-1",
          thread: undefined,
          client: {
            sessionId: "external-client",
            label: "External CLI",
            access: "full-access",
            linked: false,
          },
          capabilities: new Set(["issues"]),
          issuedAt: 1,
        };
        const outsideDenied = yield* harness
          .call("draft_issue_memories", { key: "7" }, ["issues"], outsideScope)
          .pipe(Effect.flip);
        expect(outsideDenied).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "thread_credential_required",
        });

        const missingCap = yield* harness
          .call("draft_issue_memories", { key: "7" }, ["pull-requests"])
          .pipe(Effect.flip);
        expect(missingCap).toMatchObject({
          _tag: "McpCapabilityUnavailableError",
          capability: "issues",
        });

        const crossProjectExplicit = yield* harness
          .call("draft_issue_memories", { key: "7", projectId: otherProject })
          .pipe(Effect.flip);
        expect(crossProjectExplicit).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(resolveUrlCalls).toBe(0);
        expect(projectScopeCalls).toBe(0);
        expect(draftCalls).toEqual([]);

        const crossProjectUrl = yield* harness
          .call("draft_issue_memories", { url: "https://github.com/cocode/other/issues/9" })
          .pipe(Effect.flip);
        expect(crossProjectUrl).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });

        const unboundScopeUrl = yield* harness
          .call("draft_issue_memories", { url: "https://github.com/external-org/repo/issues/9" })
          .pipe(Effect.flip);
        expect(unboundScopeUrl).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(draftCalls).toEqual([]);

        const linearKind = IssueTrackerKind.make("linear");
        let foreignReads = 0;
        const foreignProject: OrchestrationProjectShell = {
          ...project,
          id: otherProject,
          title: "Other",
          workspaceRoot: "/workspace/other",
        };
        const linearTracker: StandaloneIssueTrackerApi = {
          kind: linearKind,
          capabilities: detail.capabilities,
          standalone: {
            tracker: linearKind,
            displayName: "Linear",
            host: "linear.app",
            scopeNoun: "team",
            credential: { label: "API key", helpUrl: null },
          },
          parseIssueUrl: (link) =>
            link.href.includes("/OPS-9")
              ? { host: "linear.app", workspace: "other-ws", scope: "OPS", key: "OPS-9" }
              : null,
          probeCredential: () => Effect.succeed({ account: "fixture", scopes: [] }),
          getViewer: () => Effect.succeed("fixture"),
          listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
          getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
          getIssue: ({ key }) =>
            Effect.sync(() => {
              foreignReads += 1;
              return {
                ...detail,
                reactions: [],
                key,
                displayKey: key,
                url: "https://linear.app/other-ws/issue/OPS-9/nine",
              };
            }),
        };
        const realIssueLayer = IssueService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ProjectService.ProjectService)({
                getShell: (id) =>
                  Effect.succeed(
                    id === PROJECT_ID
                      ? Option.some(project)
                      : id === otherProject
                        ? Option.some(foreignProject)
                        : Option.none(),
                  ),
                listShells: () => Effect.succeed([project, foreignProject]),
              }),
              Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
              Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                list: () =>
                  Effect.succeed(
                    new Map([
                      [PROJECT_ID, { tracker: linearKind, scope: "ENG" }],
                      [otherProject, { tracker: linearKind, scope: "OPS" }],
                    ]),
                  ),
              }),
              Layer.succeed(
                IssueTrackerRegistry.IssueTrackerRegistry,
                IssueTrackerRegistry.fromTrackers([linearTracker]),
              ),
            ),
          ),
        );
        const realHarness = yield* makeHarness([], realIssueLayer, memoryLayer);
        const foreignStandaloneDenied = yield* realHarness
          .call("draft_issue_memories", { url: "https://linear.app/other-ws/issue/OPS-9/nine" })
          .pipe(Effect.flip);
        expect(foreignStandaloneDenied).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const foreignKeyDenied = yield* realHarness
          .call("draft_issue_memories", { key: "OPS-9" })
          .pipe(Effect.flip);
        expect(foreignKeyDenied).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        const unprefixedStandaloneKeyDenied = yield* realHarness
          .call("draft_issue_memories", { key: "10001" })
          .pipe(Effect.flip);
        expect(unprefixedStandaloneKeyDenied).toMatchObject({
          _tag: "OrchestratorMcpFailure",
          code: "capability_denied",
        });
        expect(foreignReads).toBe(0);
        expect(draftCalls).toEqual([]);

        const ownStandaloneDrafts = yield* realHarness.call("draft_issue_memories", {
          key: "ENG-42",
        });
        expect(ownStandaloneDrafts).toMatchObject({
          _tag: "drafts",
          drafts: [{ statement: "Export worker uses 500-row batches.", certainty: "clear" }],
        });
        expect(draftCalls.pop()).toEqual({
          projectId: PROJECT_ID,
          tracker: linearKind,
          host: "linear.app",
          scope: "ENG",
          key: "ENG-42",
        });

        const defaultDrafts = yield* harness.call("draft_issue_memories", {
          url: "https://github.com/cocode/cocode/issues/7",
        });
        expect(defaultDrafts).toMatchObject({
          _tag: "drafts",
          drafts: [{ statement: "Export worker uses 500-row batches.", certainty: "clear" }],
          coverage: { internalNotes: false },
        });

        const internalDrafts = yield* harness.call("draft_issue_memories", {
          key: "7",
          includeInternalNotes: true,
        });
        expect(internalDrafts).toMatchObject({
          _tag: "drafts",
          coverage: { internalNotes: true },
        });
        expect(draftCalls).toEqual([
          {
            projectId: PROJECT_ID,
            tracker: GITHUB,
            host: "github.com",
            scope: "cocode/cocode",
            key: "7",
          },
          {
            projectId: PROJECT_ID,
            tracker: GITHUB,
            host: "github.com",
            scope: "cocode/cocode",
            key: "7",
            includeInternalNotes: true,
          },
        ]);
        expect(yield* Ref.get(harness.commands)).toEqual([]);
      }),
  );
});
