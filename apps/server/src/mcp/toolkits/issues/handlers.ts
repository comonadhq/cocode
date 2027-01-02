import { AuthSourceControlWriteScope, mcpClientScopes } from "@cocode/contracts/auth";
import type { ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  IssueOperationError,
  threadIssueKeysEqual,
  type IssueDetail,
  type IssueRef,
  type ThreadIssueLink,
} from "@cocode/contracts/issue";
import type { OrchestrationV2ThreadShell } from "@cocode/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@cocode/contracts/orchestratorMcp";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as IssueMemoryService from "../../../issue/IssueMemoryService.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import { endedNote } from "../../../sourceControl/mergedListPage.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  IssueLinkFailedError,
  IssueProjectRequiredError,
  IssuesToolkit,
  IssueTargetIncompleteError,
  type IssueTargetInput,
  IssueThreadNotFoundError,
  IssueThreadRequiredError,
  type ListThreadIssuesResult,
} from "./tools.ts";

/** A resolved reference, with the host the link stores and whether it may be written. */
interface ResolvedTarget extends IssueRef {
  readonly host: string;
  readonly url: string | null;
  readonly writable: boolean;
  /** Present when resolving the URL already read the issue. */
  readonly issue?: IssueDetail;
}

/** An outside client changes a tracker only at a level whose approval needed that permission. */
const requireTrackerWrite = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap(({ client }) =>
    client === undefined || mcpClientScopes(client.access).includes(AuthSourceControlWriteScope)
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Creating or changing issues needs an MCP client approved for full access. This client can still read them.",
          }),
        ),
  ),
);

/** What the tools report from a thread shell; exported so the shape is testable without a layer. */
function listThreadIssues(
  thread: Pick<OrchestrationV2ThreadShell, "issues">,
): ListThreadIssuesResult {
  return {
    issues: (thread.issues ?? []).map((link) => ({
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

  const requireThread = Effect.fn("IssuesToolkit.requireThread")(function* (
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("issues");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new IssueThreadRequiredError();
    const thread = yield* engine.getThreadShell(threadId).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError((cause) => new IssueLinkFailedError({ cause })),
    );
    if (Option.isNone(thread) || thread.value.deletedAt !== null) {
      return yield* new IssueThreadNotFoundError({ threadId });
    }
    return thread.value;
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

  /**
   * Turns whichever shape the agent passed into one reference. A URL resolves through whichever
   * project here is a checkout of its repository; a key is completed with the named project's
   * binding, or the caller's thread's project.
   */
  const resolveTarget = Effect.fn("IssuesToolkit.resolveTarget")(function* (
    input: IssueTargetInput,
    options?: { readonly restrictToProjectId?: ProjectId | undefined },
  ) {
    yield* McpInvocationContext.requireMcpCapability("issues");
    if (input.url !== undefined) {
      const preferred =
        options?.restrictToProjectId ?? input.projectId ?? (yield* callerThread())?.projectId;
      const resolved = yield* issues.resolveUrl(
        input.url,
        preferred,
        options?.restrictToProjectId === undefined
          ? undefined
          : { restrictToProjectId: options.restrictToProjectId },
      );
      return { ...resolved, url: input.url } satisfies ResolvedTarget;
    }
    if (input.key === undefined) return yield* new IssueTargetIncompleteError();
    const key = input.key
      .trim()
      .replace(/^#(?=\d+$)/, "")
      .toUpperCase();
    if (options?.restrictToProjectId !== undefined) {
      if (input.projectId !== undefined && input.projectId !== options.restrictToProjectId) {
        return yield* new IssueOperationError({
          operation: "projectScope",
          reason: "not-found",
          detail: "This issue key is outside the calling project's bound scopes.",
        });
      }
      const scope = yield* requireProjectScope(options.restrictToProjectId, {
        key,
        strictKeyScope: true,
      });
      return {
        ...scope,
        key,
        url: null,
        writable: true,
      } satisfies ResolvedTarget;
    }
    const scope = yield* requireProjectScope(input.projectId, { key });
    return {
      ...scope,
      key,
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
    target.issue === undefined
      ? issues.detail({ ...refOf(target), brief: true })
      : Effect.succeed(target.issue);

  /** A link needs the issue's URL, which a key-only reference does not carry; one read fills it. */
  const linkFailure = <E>(cause: Cause.Cause<E>) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.failCause(cause as Cause.Cause<never>)
      : Effect.fail(new IssueLinkFailedError({ cause }));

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
          cutToLimit: true,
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
          errors: [
            ...result.errors.map((error) => ({
              projectId: error.projectId,
              message: error.message,
            })),
            ...(result.ended ?? []).map(({ projectId, host, scope }) => ({
              projectId,
              message: endedNote({
                name: scope,
                rows: "issues",
                cursorField: Object.keys(result.nextCursors).length === 0 ? null : "nextCursors",
                searches:
                  result.trackers.find((tracker) => tracker.host === host)?.capabilities?.search ===
                  true,
                query: input.query,
                state: input.state,
                limit: input.limit,
              }),
            })),
          ],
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
        yield* requireTrackerWrite;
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
        yield* requireTrackerWrite;
        const target = yield* resolveTarget(input);
        yield* issues.comment({ ...refOf(target), body: input.body, audience: input.audience });
        return identityOf(target);
      }),
    ),
    set_issue_state: McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        yield* requireTrackerWrite;
        const target = yield* resolveTarget(input);
        yield* issues.setState({
          ...refOf(target),
          state: input.state,
        });
        return identityOf(target);
      }),
    ),
    link_issue: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(input.threadId);
        const projectId = input.projectId ?? thread.projectId;
        const target: ResolvedTarget = yield* resolveTarget({ ...input, projectId });
        // A project that only lent its tracker to read the issue does not own the link: the
        // asked-for project's issues would never show it.
        if (!target.writable && target.projectId !== projectId) {
          return yield* new IssueOperationError({
            operation: "link",
            detail: `Project ${projectId} has no ${target.host} issue tracker for ${target.scope}.`,
          });
        }
        // The linked row already has its name, and linking again changes nothing.
        const linked = thread.issues?.find((link) => threadIssueKeysEqual(link, target));
        if (linked !== undefined) {
          return { ...identityOf(target), url: target.url ?? linked.url, alreadyLinked: true };
        }
        // Reading the issue proves it exists and names it for the thread's row.
        const issue = target.issue ?? (yield* issues.linkMetadata(refOf(target)));
        const url = target.url ?? issue.url;
        const { alreadyLinked } = yield* threadIssues
          .link({
            threadId: thread.id,
            ref: refOf(target),
            url,
            displayKey: issue.displayKey,
            title: issue.title,
            source: "agent",
          })
          .pipe(Effect.catchCause(linkFailure));
        return { ...identityOf(target), url, alreadyLinked };
      }),
    ),
    unlink_issue: writesThread((input) =>
      Effect.gen(function* () {
        const thread = yield* requireThread(input.threadId);
        const stored = thread.issues ?? [];
        const scoped =
          input.projectId === undefined
            ? stored
            : stored.filter((link) => link.projectId === input.projectId);
        let matches: ReadonlyArray<ThreadIssueLink>;
        if (input.url !== undefined) {
          matches = scoped.filter((link) => link.url === input.url);
        } else if (input.key !== undefined) {
          const normalizedKey = input.key.trim().toLowerCase();
          matches = scoped.filter((link) => link.key.trim().toLowerCase() === normalizedKey);
        } else {
          return yield* new IssueTargetIncompleteError();
        }
        if (matches.length > 1) {
          return yield* new IssueOperationError({
            operation: "unlinkIssue",
            detail: `Multiple linked issues match ${input.url ?? input.key}. Pass a projectId or URL to disambiguate.`,
          });
        }
        if (matches.length === 1) {
          const matched = matches[0]!;
          const { wasLinked } = yield* threadIssues
            .unlink({ threadId: thread.id, key: matched })
            .pipe(Effect.catchCause(linkFailure));
          return {
            projectId: matched.projectId,
            tracker: matched.tracker,
            host: matched.host,
            scope: matched.scope,
            key: matched.key,
            url: matched.url,
            wasLinked,
          };
        }
        const target = yield* resolveTarget({
          ...input,
          projectId: input.projectId ?? thread.projectId,
        });
        const existing = stored.find((link) => threadIssueKeysEqual(link, target));
        if (existing === undefined) return { ...identityOf(target), wasLinked: false };
        const { wasLinked } = yield* threadIssues
          .unlink({ threadId: thread.id, key: target })
          .pipe(Effect.catchCause(linkFailure));
        return { ...identityOf(target), url: existing.url, wasLinked };
      }),
    ),
    list_thread_issues: McpToolAccess.reads((input) =>
      requireThread(input.threadId).pipe(Effect.map(listThreadIssues)),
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
