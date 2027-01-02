import { AuthMcpClientAccess } from "@cocode/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import {
  IssueTrackerKind,
  IssueUnavailableError,
  type IssueDetail,
  type IssueMemoryDraftInput,
  type IssueTrackerProjectBinding,
  type ThreadIssueLink,
} from "@cocode/contracts/issue";
import type { OrchestrationProjectShell } from "@cocode/contracts/orchestrationProject";
import type { OrchestrationV2DomainEvent } from "@cocode/contracts/orchestrationV2";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { SourceControlProviderKind } from "@cocode/contracts/sourceControl";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@cocode/source-control-core/server/IssueTracker";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as IssueMemoryService from "../../../issue/IssueMemoryService.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_ID = RunId.make("run-1");
const GITHUB = IssueTrackerKind.make("github");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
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
      remoteUrl: "git@github.com:CoCode/CoCode.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "CoCode/CoCode",
    owner: "CoCode",
    name: "CoCode",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const detail: IssueDetail = {
  tracker: GITHUB,
  host: "github.com",
  scope: "cocode/cocode",
  key: "7",
  displayKey: "#7",
  title: "Seven",
  url: "https://github.com/CoCode/CoCode/issues/7",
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

const disconnectedTrackerOverrides: Partial<IssueService.IssueService["Service"]> = {
  resolveUrl: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
  projectScope: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
  newIssueScope: () => Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" })),
};

const defaultIssueOverrides: Partial<IssueService.IssueService["Service"]> = {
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
      key: url.split("/").at(-1)!,
      writable: true,
    }),
};

interface HarnessOptions {
  readonly issues?: ReadonlyArray<ThreadIssueLink>;
  readonly trackers?: ReadonlyArray<IssueTrackerApi | StandaloneIssueTrackerApi>;
  readonly binding?: IssueTrackerProjectBinding;
  readonly bindings?: ReadonlyMap<ProjectId, IssueTrackerProjectBinding>;
  readonly projectShells?: ReadonlyArray<OrchestrationProjectShell>;
  readonly issueOverrides?: Partial<IssueService.IssueService["Service"]> | null;
  readonly issueMemoryLayer?: Layer.Layer<IssueMemoryService.IssueMemoryService>;
}

const makeHarness = Effect.fn("makeIssuesToolkitHarness")(function* (options: HarnessOptions = {}) {
  const links = yield* Ref.make<ReadonlyArray<ThreadIssueService.LinkThreadIssueInput>>([]);
  const unlinks = yield* Ref.make<ReadonlyArray<ThreadIssueService.UnlinkThreadIssueInput>>([]);
  const shells = options.projectShells ?? [project];
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "cocode-mcp-issues-",
    name: "mcp-issues",
    environmentDescriptor: {
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:issues"),
        aggregateKind: "project",
        aggregateId: PROJECT_ID,
        occurredAt: project.createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: PROJECT_ID,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        },
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const shell = {
        ...liveThreadShell(THREAD_ID),
        projectId: PROJECT_ID,
      };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("seed:thread:issues"),
          type: "thread.created",
          threadId: THREAD_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:issues"),
          type: "run.created",
          threadId: THREAD_ID,
          runId: RUN_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: {
            id: RUN_ID,
            threadId: THREAD_ID,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("msg:issues:1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: DateTime.makeUnsafe(0),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ];
      yield* eventSink.write({ events });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      for (const [index, issue] of (options.issues ?? []).entries()) {
        yield* orchestrator.dispatch({
          type: "thread.issue.link",
          commandId: CommandId.make(`seed:issue-link:${index}`),
          threadId: THREAD_ID,
          tracker: issue.tracker,
          host: issue.host,
          scope: issue.scope,
          key: issue.key,
          projectId: issue.projectId,
          url: issue.url,
          displayKey: issue.displayKey,
          title: issue.title,
          source: issue.source,
        });
      }
      if (options.binding !== undefined || options.bindings !== undefined) {
        const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
        if (options.binding !== undefined) {
          yield* bindings.set({
            projectId: PROJECT_ID,
            binding: options.binding,
            updatedAt: project.updatedAt,
          });
        }
        for (const [boundProjectId, binding] of options.bindings ?? []) {
          yield* bindings.set({
            projectId: boundProjectId,
            binding,
            updatedAt: project.updatedAt,
          });
        }
      }
    }),
  );

  const layerBindings = IssueTrackerBindings.layer.pipe(Layer.provideMerge(layerBase));
  const layerSupport = layerSeed.pipe(Layer.provideMerge(layerBindings));
  const layerProjects = Layer.merge(
    layerSupport,
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (real) =>
        ProjectService.ProjectService.of({
          ...real,
          getShell: (id) =>
            Effect.succeed(Option.fromNullishOr(shells.find((candidate) => candidate.id === id))),
          listShells: () => Effect.succeed(shells),
        }),
      ),
    ).pipe(Layer.provide(layerSupport)),
  );
  const layerRealIssueService = IssueService.layer.pipe(
    Layer.provide(
      Layer.succeed(
        IssueTrackerRegistry.IssueTrackerRegistry,
        IssueTrackerRegistry.fromTrackers(options.trackers ?? []),
      ),
    ),
    Layer.provideMerge(layerProjects),
  );
  const overrides =
    options.issueOverrides === null ? undefined : (options.issueOverrides ?? defaultIssueOverrides);
  const layerIssueService =
    overrides === undefined
      ? layerRealIssueService
      : Layer.merge(
          layerRealIssueService,
          Layer.effect(
            IssueService.IssueService,
            Effect.map(IssueService.IssueService, (real) =>
              IssueService.IssueService.of({ ...real, ...overrides }),
            ),
          ).pipe(Layer.provide(layerRealIssueService)),
        );
  const layerThreadIssues = Layer.effect(
    ThreadIssueService.ThreadIssueService,
    Effect.map(ThreadIssueService.ThreadIssueService, (real) =>
      ThreadIssueService.ThreadIssueService.of({
        ...real,
        link: (input) =>
          Ref.update(links, (recorded) => [...recorded, input]).pipe(
            Effect.andThen(real.link(input)),
          ),
        unlink: (input) =>
          Ref.update(unlinks, (recorded) => [...recorded, input]).pipe(
            Effect.andThen(real.unlink(input)),
          ),
      }),
    ),
  ).pipe(Layer.provide(ThreadIssueService.layer), Layer.provideMerge(layerIssueService));
  const layerIssueMemory =
    options.issueMemoryLayer ??
    Layer.succeed(
      IssueMemoryService.IssueMemoryService,
      IssueMemoryService.IssueMemoryService.of({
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
    );

  const built = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
      Layer.provideMerge(Layer.merge(layerThreadIssues, layerIssueMemory)),
    ),
  );
  const toolkit = yield* IssuesToolkit.pipe(Effect.provideContext(built));
  const threadIssues = yield* ThreadIssueService.ThreadIssueService.pipe(
    Effect.provideContext(built),
  );
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues"],
    caller?: McpInvocationContext.McpInvocationScope | McpInvocationContext.McpClientCaller,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provideService(
        McpInvocationContext.McpInvocationContext,
        caller === undefined
          ? invocation(capabilities)
          : "requestNamespace" in caller
            ? caller
            : { ...invocation(capabilities), thread: undefined, client: caller },
      ),
      Effect.provideContext(built),
    );
  return { links, unlinks, call, threadIssues };
});

const LINEAR = IssueTrackerKind.make("linear");

const makeLinearTracker = (
  overrides: Partial<StandaloneIssueTrackerApi>,
): StandaloneIssueTrackerApi => ({
  kind: LINEAR,
  capabilities: detail.capabilities,
  standalone: {
    tracker: LINEAR,
    displayName: "Linear",
    host: "linear.app",
    scopeNoun: "team",
    credential: { label: "Personal API key", helpUrl: null },
  },
  parseIssueUrl: () => null,
  probeCredential: () => Effect.succeed({ account: "user", scopes: [] }),
  getViewer: () => Effect.succeed("user"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
  getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
  getIssue: () => Effect.die("unused"),
  ...overrides,
});

describe("issue toolkit handlers", () => {
  it.effect(
    "[control:compat-linear-read] returns a Linear issue by URL with one issue read left before the rate limit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const url = "https://linear.app/acme/issue/ENG-7/seven";
          const readsLeft = yield* Ref.make(1);
          const linear = makeLinearTracker({
            parseIssueUrl: (link) =>
              link.href === url
                ? { host: "linear.app", workspace: "acme", scope: "ENG", key: "ENG-7" }
                : null,
            getIssue: ({ key }) =>
              Ref.getAndUpdate(readsLeft, (left) => left - 1).pipe(
                Effect.flatMap((left) =>
                  left > 0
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
                          tracker: LINEAR,
                          operation: "getIssue",
                          reason: "rate-limited",
                          detail: "Linear's rate limit was reached.",
                        }),
                      ),
                ),
              ),
          });
          const harness = yield* makeHarness({
            trackers: [linear],
            binding: { tracker: LINEAR, scope: "ENG" },
            issueOverrides: null,
          });
          const result = yield* harness.call("read_issue", { url }).pipe(Effect.result);
          expect(result).toMatchObject({
            _tag: "Success",
            success: { url, displayKey: "ENG-7", title: "Seven", body: "Repro steps" },
          });
          expect(yield* Ref.get(readsLeft)).toBe(0);
        }),
      ),
  );

  it.effect(
    "[control:int-issue-explicit-scope] files a fork's issue upstream only when its scope is named",
    () =>
      Effect.scoped(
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
          const harness = yield* makeHarness({
            projectShells: [fork],
            trackers: [github],
            issueOverrides: null,
          });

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
      ),
  );

  it.effect(
    "[control:s3-issue-mcp-cross-server] refuses unscoped create_issue on a cross-server fork while honoring explicit upstream scope, Settings bindings, and key-only reads",
    () =>
      Effect.scoped(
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

          const harness = yield* makeHarness({
            projectShells: [crossServerFork],
            trackers: [github],
            issueOverrides: null,
          });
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
          const linear = makeLinearTracker({
            create: ({ scope }) =>
              Effect.sync(() => {
                filed.push({ tracker: "linear", scope });
                return {
                  key: `${scope}-1`,
                  displayKey: `${scope}-1`,
                  url: `https://linear.app/acme/issue/${scope}-1`,
                };
              }),
          });
          const boundHarness = yield* makeHarness({
            projectShells: [crossServerFork],
            trackers: [github, linear],
            binding: { tracker: LINEAR, scope: "ENG" },
            issueOverrides: null,
          });
          expect(
            yield* boundHarness.call("create_issue", { title: "Settings wins" }),
          ).toMatchObject({
            tracker: LINEAR,
            scope: "ENG",
          });
          expect(filed).toEqual([
            { tracker: "github", scope: "acme/web" },
            { tracker: "linear", scope: "ENG" },
          ]);
        }),
      ),
  );

  it.effect("files an issue in the bound Linear team an agent names", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const filedIn = yield* Ref.make<ReadonlyArray<string>>([]);
        const linear = makeLinearTracker({
          create: ({ scope }) =>
            Ref.update(filedIn, (teams) => [...teams, scope]).pipe(
              Effect.as({
                key: `${scope}-1`,
                url: `https://linear.app/acme/issue/${scope}-1`,
                displayKey: `${scope}-1`,
              }),
            ),
        });
        const harness = yield* makeHarness({
          trackers: [linear],
          binding: { tracker: LINEAR, scope: "ENG", additionalScopes: ["OPS"] },
          issueOverrides: null,
        });

        expect(
          yield* harness.call("create_issue", { title: "Backup ran twice", scope: "ops" }),
        ).toMatchObject({ tracker: LINEAR, scope: "OPS", key: "OPS-1" });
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
    ),
  );

  it.effect("refuses a credential without the issues capability", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const error = yield* harness
          .call("list_thread_issues", {}, ["pull-requests"])
          .pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "McpCapabilityUnavailableError",
          capability: "issues",
        });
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
      }),
    ),
  );

  it.effect("lets outside clients read issues, and change them only at full access", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const writes = yield* Ref.make<ReadonlyArray<string>>([]);
        const wrote = (name: string) => Ref.update(writes, (names) => [...names, name]);
        const harness = yield* makeHarness({
          issueOverrides: {
            ...defaultIssueOverrides,
            create: () =>
              wrote("create").pipe(Effect.as({ key: "8", url: detail.url, displayKey: "#8" })),
            comment: () => wrote("comment"),
            setState: () => wrote("setState"),
          },
        });
        const target = { projectId: PROJECT_ID, key: "7" };
        for (const access of AuthMcpClientAccess.literals) {
          const client = { sessionId: "session-1", label: "Outside", access };
          expect(yield* harness.call("read_issue", target, ["issues"], client)).toMatchObject({
            title: "Seven",
          });
          const results = yield* Effect.all([
            harness
              .call("create_issue", { projectId: PROJECT_ID, title: "New" }, ["issues"], client)
              .pipe(Effect.result),
            harness
              .call("comment_on_issue", { ...target, body: "Hi" }, ["issues"], client)
              .pipe(Effect.result),
            harness
              .call("set_issue_state", { ...target, state: "closed" }, ["issues"], client)
              .pipe(Effect.result),
          ]);
          for (const result of results) {
            if (access === "full-access") expect(result._tag, access).toBe("Success");
            else expect(result, access).toMatchObject({ failure: { code: "capability_denied" } });
          }
        }
        expect(yield* Ref.get(writes)).toEqual(["create", "comment", "setState"]);
      }),
    ),
  );

  it.effect("links by URL with source agent on the token's thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const result = yield* harness.call("link_issue", {
          url: "https://github.com/CoCode/CoCode/issues/7",
        });
        expect(result).toEqual({
          projectId: PROJECT_ID,
          tracker: "github",
          host: "github.com",
          scope: "cocode/cocode",
          key: "7",
          url: "https://github.com/CoCode/CoCode/issues/7",
          alreadyLinked: false,
        });
        expect(yield* Ref.get(harness.links)).toEqual([
          {
            threadId: THREAD_ID,
            ref: {
              projectId: PROJECT_ID,
              tracker: "github",
              host: "github.com",
              scope: "cocode/cocode",
              key: "7",
            },
            url: "https://github.com/CoCode/CoCode/issues/7",
            displayKey: detail.displayKey,
            title: detail.title,
            source: "agent",
          },
        ]);
      }),
    ),
  );

  it.effect("reads but refuses to link an issue another project only lends its tracker for", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const lent = { ...detail, projectId: ProjectId.make("other"), writable: false };
        const harness = yield* makeHarness({
          issueOverrides: {
            detail: () => Effect.succeed(lent),
            linkMetadata: () => Effect.succeed(lent),
            resolveUrl: (url) =>
              Effect.succeed({
                projectId: ProjectId.make("other"),
                tracker: GITHUB,
                host: "github.com",
                scope: "acme/api",
                key: url.split("/").at(-1)!,
                writable: false,
              }),
          },
        });
        const url = "https://github.com/acme/api/issues/5";
        expect(yield* harness.call("read_issue", { url })).toMatchObject({ key: "5" });
        for (const params of [{ url }, { url, projectId: PROJECT_ID }]) {
          expect(yield* harness.call("link_issue", params).pipe(Effect.flip)).toMatchObject({
            _tag: "IssueOperationError",
            operation: "link",
          });
        }
        expect(yield* Ref.get(harness.links)).toEqual([]);
      }),
    ),
  );

  it.effect("lists linked issues as named when linked and unlinks by display key", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          issues: [
            {
              tracker: GITHUB,
              host: "github.com",
              scope: "cocode/cocode",
              key: "7",
              projectId: PROJECT_ID,
              url: detail.url,
              source: "manual",
              linkedAt: "2026-08-10T00:00:00.000Z",
              displayKey: "#7",
              title: "Seven",
            },
          ],
        });
        const result = yield* harness.call("list_thread_issues", {});
        expect(result.issues).toMatchObject([{ key: "7", title: "Seven", displayKey: "#7" }]);
        const unlinked = yield* harness.call("unlink_issue", { key: "#7" });
        expect(unlinked).toMatchObject({ key: "7", wasLinked: true });
      }),
    ),
  );

  it.effect("links by key through the thread's project and reads the URL from the tracker", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const result = yield* harness.call("link_issue", { key: "7" });
        expect(result).toMatchObject({ url: detail.url });
        expect(yield* Ref.get(harness.links)).toMatchObject([{ url: detail.url }]);
        // Named by key and never read: the identity has no URL rather than an empty one, so it can
        // be handed to another issue tool as it is.
        const unlinked = yield* harness.call("unlink_issue", { key: "8" });
        expect(unlinked).toMatchObject({ key: "8", wasLinked: false });
        expect(unlinked).not.toHaveProperty("url");
      }),
    ),
  );

  it.effect.each(["url", "key"] as const)(
    "unlinks a stored issue by %s after its tracker disconnects",
    (field) =>
      Effect.scoped(
        Effect.gen(function* () {
          const key = "ENG-7";
          const url = "https://linear.app/acme/issue/ENG-7/seven";
          const saved = linkedIssue({
            tracker: LINEAR,
            host: "linear.app",
            scope: "ENG",
            key,
            url,
            displayKey: key,
          });
          const harness = yield* makeHarness({
            issues: [saved],
            issueOverrides: disconnectedTrackerOverrides,
          });
          const result = yield* harness.call("unlink_issue", { [field]: saved[field] });
          expect(result).toEqual({
            projectId: PROJECT_ID,
            tracker: LINEAR,
            host: "linear.app",
            scope: "ENG",
            key,
            url,
            wasLinked: true,
          });
          expect(yield* Ref.get(harness.unlinks)).toMatchObject([
            {
              threadId: THREAD_ID,
              key: {
                tracker: LINEAR,
                host: "linear.app",
                scope: "ENG",
                key,
              },
            },
          ]);
        }),
      ),
  );

  it.effect("rejects an ambiguous issue key and honors an explicit project", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const otherProject = ProjectId.make("other-project");
        const other = linkedIssue({
          projectId: otherProject,
          scope: "cocode/other",
          url: "https://github.com/cocode/other/issues/7",
        });
        const harness = yield* makeHarness({
          issues: [
            linkedIssue(),
            linkedIssue({
              scope: "cocode/legacy",
              url: "https://github.com/cocode/legacy/issues/7",
            }),
            other,
          ],
          issueOverrides: disconnectedTrackerOverrides,
        });
        const error = yield* harness.call("unlink_issue", { key: other.key }).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "IssueOperationError", operation: "unlinkIssue" });
        const wrongProject = yield* harness
          .call("unlink_issue", { url: other.url, projectId: PROJECT_ID })
          .pipe(Effect.flip);
        expect(wrongProject).toMatchObject({ _tag: "IssueUnavailableError" });
        expect(yield* Ref.get(harness.unlinks)).toEqual([]);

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
        expect(yield* Ref.get(harness.unlinks)).toMatchObject([
          {
            threadId: THREAD_ID,
            key: {
              tracker: GITHUB,
              scope: other.scope,
              key: other.key,
            },
          },
        ]);
      }),
    ),
  );

  it.effect(
    "[control:b02-issue-draft-mcp] gates draft_issue_memories to same-project CoCode threads and extracts drafts read-only",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const otherProject = ProjectId.make("other-project");
          const draftCalls: Array<IssueMemoryDraftInput> = [];
          let resolveUrlCalls = 0;
          let projectScopeCalls = 0;

          const memoryLayer = Layer.succeed(
            IssueMemoryService.IssueMemoryService,
            IssueMemoryService.IssueMemoryService.of({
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
            }),
          );

          const harness = yield* makeHarness({
            issueOverrides: {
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
                    key: url.split("/").at(-1)!,
                    writable: !isExternal,
                  };
                }),
            },
            issueMemoryLayer: memoryLayer,
          });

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

          let foreignReads = 0;
          const foreignProject: OrchestrationProjectShell = {
            ...project,
            id: otherProject,
            title: "Other",
            workspaceRoot: "/workspace/other",
          };
          const linearTracker = makeLinearTracker({
            parseIssueUrl: (link) =>
              link.href.includes("/OPS-9")
                ? { host: "linear.app", workspace: "other-ws", scope: "OPS", key: "OPS-9" }
                : null,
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
          });
          const realHarness = yield* makeHarness({
            projectShells: [project, foreignProject],
            trackers: [linearTracker],
            bindings: new Map([
              [PROJECT_ID, { tracker: LINEAR, scope: "ENG" }],
              [otherProject, { tracker: LINEAR, scope: "OPS" }],
            ]),
            issueOverrides: null,
            issueMemoryLayer: memoryLayer,
          });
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
            tracker: LINEAR,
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
          expect(yield* Ref.get(harness.links)).toEqual([]);
          expect(yield* Ref.get(harness.unlinks)).toEqual([]);
        }),
      ),
  );

  describe.each([
    ["links a Linear issue by canonical key so linkedThreads and URL calls match", "ENG-7"],
    ["links a Linear issue by lowercase key so linkedThreads and URL calls match", "eng-7"],
  ] as const)("%s", (title, key) => {
    it.effect(title, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const url = "https://linear.app/acme/issue/ENG-7/seven";
          const linear = makeLinearTracker({
            parseIssueUrl: (link) =>
              link.href === url
                ? { host: "linear.app", workspace: "acme", scope: "ENG", key: "ENG-7" }
                : null,
            getIssue: ({ key: requested }) => {
              const canonical = requested.trim().toUpperCase();
              return canonical === "ENG-7"
                ? Effect.succeed({
                    ...detail,
                    reactions: [],
                    key: canonical,
                    displayKey: canonical,
                    url,
                  })
                : Effect.fail(
                    new IssueTrackerError({
                      tracker: LINEAR,
                      operation: "getIssue",
                      reason: "not-found",
                      detail: "Not found",
                    }),
                  );
            },
          });
          const harness = yield* makeHarness({
            trackers: [linear],
            binding: { tracker: LINEAR, scope: "ENG" },
            issueOverrides: null,
          });

          const linked = yield* harness.call("link_issue", { key });
          expect(linked.alreadyLinked).toBe(false);

          const found = yield* harness.threadIssues.linkedThreads({
            tracker: LINEAR,
            host: "linear.app",
            scope: "ENG",
            key: "ENG-7",
          });
          expect(found.threads.map((thread) => thread.id)).toEqual([THREAD_ID]);

          const relinked = yield* harness.call("link_issue", { url });
          expect(relinked.alreadyLinked).toBe(true);
          expect((yield* harness.call("list_thread_issues", {})).issues).toHaveLength(1);

          const unlinked = yield* harness.call("unlink_issue", { url });
          expect(unlinked.wasLinked).toBe(true);

          expect((yield* harness.call("link_issue", { url })).alreadyLinked).toBe(false);
          expect((yield* harness.call("unlink_issue", { key })).wasLinked).toBe(true);
        }),
      ),
    );
  });
});
