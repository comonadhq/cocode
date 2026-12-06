import {
  IssueOperationError,
  OrchestratorMcpFailure,
  type IssueDetail,
  type IssueRef,
  type ProjectId,
  type ThreadId,
  type ThreadIssueLink,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";

import * as IssueMemoryService from "../../../issue/IssueMemoryService.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  IssueProjectRequiredError,
  IssuesToolkit,
  IssueTargetIncompleteError,
  type IssueTargetInput,
  IssueThreadRequiredError,
  type ListThreadIssuesResult,
} from "./tools.ts";

/** A resolved reference, with the host the link stores and whether it may be written. */
interface ResolvedTarget extends IssueRef {
  readonly host: string;
  readonly url: string | null;
  readonly writable: boolean;
  readonly issue?: IssueDetail;
}

function listThreadIssues(issues: ReadonlyArray<ThreadIssueLink>): ListThreadIssuesResult {
  return {
    issues: issues.map((link) => ({
      projectId: link.projectId,
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      key: link.key,
      url: link.url,
      source: link.source,
      displayKey: link.displayKey,
      title: link.title,
    })),
  };
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const issues = yield* IssueService.IssueService;
  const issueMemories = yield* IssueMemoryService.IssueMemoryService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;

  /** The caller's own thread, read when a tool defaults to it. */
  const callerThread = Effect.fn("IssuesToolkit.callerThread")(function* () {
    const scope = yield* McpInvocationContext.requireMcpCapability("issues");
    return scope.thread === undefined
      ? undefined
      : yield* engine.getThreadShell(scope.thread.threadId).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((shell) => shell ?? undefined),
        );
  });

  const threadIdFor = Effect.fn("IssuesToolkit.threadIdFor")(function* (
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("issues");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new IssueThreadRequiredError();
    return threadId;
  });

  const threadIssueTarget = Effect.fn("IssuesToolkit.threadIssueTarget")(function* (
    input: IssueTargetInput & { readonly threadId?: ThreadId | undefined },
  ) {
    const threadId = yield* threadIdFor(input.threadId);
    const target = { threadId, projectId: input.projectId };
    if (input.url !== undefined) {
      return {
        ...target,
        issue: { kind: "url", url: input.url },
      } satisfies ThreadIssueService.ThreadIssueTarget;
    }
    if (input.key === undefined) return yield* new IssueTargetIncompleteError();
    return {
      ...target,
      issue: { kind: "key", key: input.key },
    } satisfies ThreadIssueService.ThreadIssueTarget;
  });

  /** Where a key-only reference is read: the named project's tracker, or the caller's thread's. */
  const requireProjectScope = Effect.fn("IssuesToolkit.requireProjectScope")(function* (
    requested: ProjectId | undefined,
    select?: {
      readonly key?: string | undefined;
      readonly scope?: string | undefined;
      readonly strictKeyScope?: boolean | undefined;
    },
  ) {
    // A named project skips the caller's thread, so the capability is checked here too.
    yield* McpInvocationContext.requireMcpCapability("issues");
    const projectId = requested ?? (yield* callerThread())?.projectId;
    if (projectId === undefined) return yield* new IssueProjectRequiredError();
    return yield* issues.projectScope(projectId, select).pipe(
      Effect.catchTags({
        IssueUnavailableError: () =>
          Effect.fail(new IssueService.IssueProjectNotFoundError({ projectId })),
      }),
    );
  });

  const requireNewIssueScope = Effect.fn("IssuesToolkit.requireNewIssueScope")(function* (
    requested: ProjectId | undefined,
    scope: string | undefined,
  ) {
    yield* McpInvocationContext.requireMcpCapability("issues");
    const projectId = requested ?? (yield* callerThread())?.projectId;
    if (projectId === undefined) return yield* new IssueProjectRequiredError();
    return yield* issues.newIssueScope(projectId, scope).pipe(
      Effect.catchTags({
        IssueUnavailableError: () =>
          Effect.fail(new IssueService.IssueProjectNotFoundError({ projectId })),
      }),
    );
  });

  const resolveTarget = Effect.fn("IssuesToolkit.resolveTarget")(function* (
    input: IssueTargetInput,
    options?: { readonly restrictToProjectId?: ProjectId },
  ) {
    yield* McpInvocationContext.requireMcpCapability("issues");
    if (input.url !== undefined) {
      const preferred = input.projectId ?? (yield* callerThread())?.projectId;
      const resolved = yield* issues.resolveUrl(input.url, preferred, options);
      return { ...resolved, url: input.url } satisfies ResolvedTarget;
    }
    if (input.key === undefined) return yield* new IssueTargetIncompleteError();
    if (options?.restrictToProjectId !== undefined) {
      if (input.projectId !== undefined && input.projectId !== options.restrictToProjectId) {
        return yield* new IssueOperationError({
          operation: "projectScope",
          reason: "not-found",
          detail: "This issue key is outside the calling project's bound scopes.",
        });
      }
      const scope = yield* requireProjectScope(options.restrictToProjectId, {
        key: input.key,
        strictKeyScope: true,
      });
      return {
        ...scope,
        key: input.key,
        url: null,
        writable: true,
      } satisfies ResolvedTarget;
    }
    const scope = yield* requireProjectScope(input.projectId, { key: input.key });
    return {
      ...scope,
      key: input.key,
      url: null,
      writable: true,
    } satisfies ResolvedTarget;
  });

  /** Without a URL when the issue was named by key and never read: an empty one is not reusable. */
  const identityOf = (target: ResolvedTarget) => ({
    projectId: target.projectId,
    tracker: target.tracker,
    host: target.host,
    scope: target.scope,
    key: target.key,
    ...(target.url === null ? {} : { url: target.url }),
  });

  const refOf = (target: ResolvedTarget): IssueRef & { readonly host: string } => ({
    projectId: target.projectId,
    tracker: target.tracker,
    host: target.host,
    scope: target.scope,
    key: target.key,
  });

  const readIssue = (target: ResolvedTarget) =>
    target.issue === undefined ? issues.detail(refOf(target)) : Effect.succeed(target.issue);

  /** A tool that changes `threadId`, or the caller's own thread when it is omitted. */
  const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
    handle: (params: P) => Effect.Effect<A, E, R>,
  ) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

  return {
    list_issues: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projectId } = yield* requireProjectScope(input.projectId);
        const result = yield* issues.list({
          projectId,
          state: input.state ?? "open",
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursors === undefined ? {} : { cursors: input.cursors }),
        });
        return {
          issues: result.entries.map((entry) => ({
            projectId: entry.projectId,
            tracker: entry.tracker,
            host: entry.host,
            scope: entry.scope,
            key: entry.key,
            url: entry.url,
            displayKey: entry.displayKey,
            title: entry.title,
            state: entry.state,
            author: entry.author?.login ?? null,
            assignees: entry.assignees.map((actor) => actor.login),
            labels: entry.labels.map((label) => label.name),
            updatedAt: entry.updatedAt,
            commentCount: entry.commentCount,
          })),
          nextCursors: result.nextCursors,
          errors: result.errors.map((error) => ({
            projectId: error.projectId,
            message: error.message,
          })),
        };
      }),
    ),
    read_issue: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const target = yield* resolveTarget(input);
        const detail = yield* readIssue(target);
        return {
          ...identityOf(target),
          url: target.url ?? detail.url,
          displayKey: detail.displayKey,
          title: detail.title,
          state: detail.state,
          writable: detail.writable,
          capabilities: detail.capabilities,
          states: detail.states,
          author: detail.author?.login ?? null,
          assignees: detail.assignees.map((actor) => actor.login),
          labels: detail.labels.map((label) => label.name),
          createdAt: detail.createdAt,
          updatedAt: detail.updatedAt,
          closedAt: detail.closedAt,
          body: detail.body,
          comments: detail.comments.map((comment) => ({
            id: comment.id,
            author: comment.author?.login ?? null,
            body: comment.body,
            createdAt: comment.createdAt,
            ...(comment.internal === true ? { internal: true } : {}),
          })),
          commentsTruncated: detail.commentsCursor !== null || detail.commentsUnavailable === true,
          linkedPullRequests: detail.linkedPullRequests.map((pullRequest) => ({
            url: pullRequest.url,
            title: pullRequest.title,
            state: pullRequest.state,
            closesIssue: pullRequest.closesIssue,
          })),
        };
      }),
    ),
    create_issue: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const scope = yield* requireNewIssueScope(input.projectId, input.scope);
        const created = yield* issues.create({
          ...scope,
          title: input.title,
          body: input.body ?? "",
          labels: input.labels ?? [],
          assignees: input.assignees ?? [],
        });
        return {
          ...scope,
          key: created.key,
          url: created.url,
          displayKey: created.displayKey,
        };
      }),
    ),
    comment_on_issue: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const target = yield* resolveTarget(input);
        yield* issues.comment({ ...refOf(target), body: input.body, audience: input.audience });
        return identityOf(target);
      }),
    ),
    set_issue_state: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const target = yield* resolveTarget(input);
        yield* issues.setState({
          ...refOf(target),
          state: input.state,
        });
        return identityOf(target);
      }),
    ),
    link_issue: writesThread((input) =>
      threadIssueTarget(input).pipe(
        Effect.flatMap((target) => threadIssues.link({ ...target, source: "agent" })),
      ),
    ),
    unlink_issue: writesThread((input) =>
      threadIssueTarget(input).pipe(Effect.flatMap(threadIssues.unlink)),
    ),
    list_thread_issues: McpToolAccess.reads((input) =>
      threadIdFor(input.threadId).pipe(
        Effect.flatMap(threadIssues.list),
        Effect.map(listThreadIssues),
      ),
    ),
    draft_issue_memories: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.requireMcpCapability("issues");
        if (scope.client !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "thread_credential_required",
            message: "draft_issue_memories requires an authenticated CoCode thread caller.",
          });
        }
        const thread = yield* callerThread();
        if (thread === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: "The calling CoCode thread could not be loaded.",
          });
        }
        if (input.projectId !== undefined && input.projectId !== thread.projectId) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "draft_issue_memories only reads issues in the calling thread's project.",
          });
        }
        const target = yield* resolveTarget(
          {
            ...(input.url === undefined ? {} : { url: input.url }),
            ...(input.key === undefined ? {} : { key: input.key }),
            projectId: thread.projectId,
          },
          { restrictToProjectId: thread.projectId },
        ).pipe(
          Effect.catchTags({
            IssueOperationError: (error) =>
              (error.operation === "resolveUrl" || error.operation === "projectScope") &&
              error.reason === "not-found"
                ? Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "capability_denied",
                      message:
                        "draft_issue_memories only reads issues in the calling thread's project.",
                    }),
                  )
                : Effect.fail(error),
          }),
        );
        if (target.projectId !== thread.projectId || !target.writable) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "draft_issue_memories only reads issues in the calling thread's project.",
          });
        }
        return yield* issueMemories.draft({
          ...refOf(target),
          ...(input.includeInternalNotes === true ? { includeInternalNotes: true } : {}),
        });
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof IssuesToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(IssuesToolkit, make);
