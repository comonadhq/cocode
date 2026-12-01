import { assert, it } from "@effect/vitest";
import {
  IssueTrackerKind,
  type OrchestrationProjectShell,
  ProjectId,
  SourceControlProviderKind,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@cocode/source-control-core/server/IssueTracker";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { issues as forgeApiIssues } from "./forgeApi.ts";
import { StepReferences } from "./runReferences.ts";
import * as WorkflowForge from "./WorkflowForge.ts";
import type { ReferenceInput } from "./WorkflowStore.ts";

const projectId = ProjectId.make("project-1");
const forge = WorkflowForge.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(IssueService.IssueService)({ comment: () => Effect.void }),
      Layer.mock(PullRequestService.PullRequestService)({
        runAction: () => Effect.void as never,
        detail: () =>
          Effect.succeed({
            projectId,
            repository: "Me/App",
            number: 7,
            title: "Minutes wrap at the hour",
            url: "https://github.com/Me/App/pull/7",
            state: "merged",
          } as never),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
      }),
    ),
  ),
);

it.effect("what a step does through the forge is kept against it, one key per thing", () =>
  Effect.gen(function* () {
    const { issues, pullRequests } = yield* WorkflowForge.WorkflowForge;
    const noted: Array<ReferenceInput> = [];
    const inStep = Context.make(StepReferences, {
      note: (reference) => Effect.sync(() => void noted.push(reference)),
    });
    const issue = {
      projectId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "me/app",
      key: "3",
    };
    yield* Effect.provideContext(
      Effect.all([
        // By its address, then as a listing names it: the same pull request either way.
        pullRequests.act(
          { project: "/home/me/app", url: "https://github.com/Me/App/pull/7" },
          "merge",
        ),
        pullRequests.read({ projectId, host: "github.com", repository: "me/app", number: 7 }),
        issues.comment(issue, "Looking at it."),
      ]),
      inStep,
    );
    // Outside a step nothing is kept.
    yield* issues.comment(issue, "Again.");
    assert.deepStrictEqual(
      noted.map(({ kind, key, title, state }) => ({ kind, key, title, state })),
      [
        { kind: "pullRequest", key: noted[1]!.key, title: "", state: undefined },
        {
          kind: "pullRequest",
          key: '["github.com","me/app",7]',
          title: "Minutes wrap at the hour",
          state: "merged",
        },
        { kind: "issue", key: '["github","github.com","me/app","3"]', title: "", state: undefined },
      ],
    );
    assert.deepStrictEqual(noted[1]!.address, {
      projectId,
      host: "github.com",
      repository: "me/app",
      number: 7,
    });
  }).pipe(Effect.provide(forge)),
);

it.effect("a step can name its project by a Windows folder", () =>
  Effect.gen(function* () {
    const { pullRequests } = yield* WorkflowForge.WorkflowForge;
    const noted: Array<ReferenceInput> = [];
    const inStep = Context.make(StepReferences, {
      note: (reference) => Effect.sync(() => void noted.push(reference)),
    });
    for (const project of ["C:\\Users\\me\\app", "C:/Users/me/app"]) {
      yield* Effect.provideContext(
        pullRequests.act({ project, url: "https://github.com/Me/App/pull/7" }, "merge"),
        inStep,
      );
    }
    const address = { projectId, host: "github.com", repository: "me/app", number: 7 };
    assert.deepStrictEqual(
      noted.map((reference) => reference.address),
      [address, address],
    );
  }).pipe(Effect.provide(forge)),
);

it("a step's pull requests are the ones its thread was linked to while it ran", () => {
  const link = (number: number, linkedAt: string, source = "agent") => ({
    host: "github.com",
    repository: "me/app",
    number,
    url: `https://github.com/me/app/pull/${number}`,
    source,
    linkedAt,
    snapshot: null,
  });
  const references = WorkflowForge.linkedPullRequestReferences(
    {
      projectId,
      pullRequests: [
        link(1, "2026-01-01T00:00:00.000Z"),
        link(2, "2026-01-01T00:10:00.000Z"),
        link(3, "2026-01-01T00:10:00.000Z", "stack-dismissed"),
      ] as never,
    },
    Date.parse("2026-01-01T00:05:00.000Z"),
  );
  assert.deepStrictEqual(
    references.map((reference) => [reference.key, reference.url]),
    [['["github.com","me/app",2]', "https://github.com/me/app/pull/2"]],
  );
});

it.effect(
  "[control:s3-issue-workflow-create] forwards optional scope through WorkflowForge.issues.create and refuses unscoped or invalid cross-server fork writes",
  () =>
    Effect.gen(function* () {
      const filed: Array<{ readonly tracker: string; readonly scope: string }> = [];
      const githubKind = IssueTrackerKind.make("github");
      const linearKind = IssueTrackerKind.make("linear");
      const forkProject: OrchestrationProjectShell = {
        id: projectId,
        title: "fork",
        workspaceRoot: "/home/me/fork",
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
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-01T00:00:00Z",
      };
      const capabilities = {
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
      };
      const github: IssueTrackerApi = {
        kind: githubKind,
        capabilities,
        getViewer: () => Effect.succeed("bot"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getIssue: () => Effect.die("unused"),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
        create: ({ scope }) =>
          Effect.sync(() => {
            filed.push({ tracker: "github", scope });
            return { key: "1", displayKey: "#1", url: `https://github.com/${scope}/issues/1` };
          }),
      };
      const linear: StandaloneIssueTrackerApi = {
        kind: linearKind,
        capabilities,
        standalone: {
          tracker: linearKind,
          displayName: "Linear",
          host: "linear.app",
          scopeNoun: "team",
          credential: { label: "API key", helpUrl: null },
        },
        parseIssueUrl: () => null,
        probeCredential: () => Effect.succeed({ account: "bot", scopes: [] }),
        getViewer: () => Effect.succeed("bot"),
        listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
        getIssue: () => Effect.die("unused"),
        getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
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

      const makeForgeLayer = (
        bindings: ReadonlyMap<
          ProjectId,
          { readonly tracker: IssueTrackerKind; readonly scope: string }
        > = new Map(),
      ) => {
        const projectSvc = Layer.mock(ProjectService.ProjectService)({
          getByWorkspaceRoot: () => Effect.succeedSome({ id: projectId } as never),
          getShell: (id) =>
            Effect.succeed(id === projectId ? Option.some(forkProject) : Option.none()),
          listShells: () => Effect.succeed([forkProject]),
        });
        const issueSvc = IssueService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              projectSvc,
              Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
              Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
                list: () => Effect.succeed(bindings),
              }),
              Layer.succeed(
                IssueTrackerRegistry.IssueTrackerRegistry,
                IssueTrackerRegistry.fromTrackers([github, linear]),
              ),
            ),
          ),
        );
        return WorkflowForge.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              issueSvc,
              projectSvc,
              Layer.mock(PullRequestService.PullRequestService)({}),
            ),
          ),
        );
      };

      const runWith = <A, E>(
        effect: Effect.Effect<A, E, WorkflowForge.WorkflowForge>,
        bindings?: ReadonlyMap<
          ProjectId,
          { readonly tracker: IssueTrackerKind; readonly scope: string }
        >,
      ) => effect.pipe(Effect.provide(makeForgeLayer(bindings)));

      const omitted = yield* runWith(
        forgeApiIssues.create({ project: "/home/me/fork", title: "Omitted" }).pipe(Effect.flip),
      );
      assert.include(omitted.reason, "acme/web");
      assert.deepStrictEqual(filed, []);

      for (const badScope of ["   ", "other/repo"]) {
        const invalid = yield* runWith(
          forgeApiIssues
            .create({ project: "/home/me/fork", scope: badScope, title: "Bad" })
            .pipe(Effect.flip),
        );
        assert.include(invalid.reason, "acme/web");
        assert.deepStrictEqual(filed, []);
      }

      const explicit = yield* runWith(
        forgeApiIssues.create({ project: "/home/me/fork", scope: "acme/web", title: "Upstream" }),
      );
      assert.strictEqual(explicit.url, "https://github.com/acme/web/issues/1");

      const bound = yield* runWith(
        forgeApiIssues.create({ project: "/home/me/fork", title: "Bound" }),
        new Map([[projectId, { tracker: linearKind, scope: "ENG" }]]),
      );
      assert.strictEqual(bound.key, "ENG-1");
      assert.deepStrictEqual(filed, [
        { tracker: "github", scope: "acme/web" },
        { tracker: "linear", scope: "ENG" },
      ]);
    }),
);
