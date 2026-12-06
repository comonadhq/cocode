import {
  CommandId,
  IssueOperationError,
  threadIssueKeysEqual,
  type IssueError,
  type IssueLinkedThreadsResult,
  type IssueRef,
  type ProjectId,
  type ThreadId,
  type ThreadIssueKey,
  type ThreadIssueLink,
  type ThreadIssueLinkSource,
} from "@cocode/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as IssueService from "../issue/IssueService.ts";
import { listLinkedIssueThreads } from "../issue/linkedThreads.ts";
import * as Orchestrator from "./Orchestrator.ts";

export interface ThreadIssueTarget {
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly issue:
    | { readonly kind: "url"; readonly url: string }
    | { readonly kind: "key"; readonly key: string };
}

export class IssueThreadNotFoundError extends Schema.TaggedError<IssueThreadNotFoundError>()(
  "IssueThreadNotFoundError",
  { threadId: Schema.String },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class IssueLinkFailedError extends Schema.TaggedError<IssueLinkFailedError>()(
  "IssueLinkFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not change the issue link.";
  }
}

type IssueIdentity = IssueRef & { readonly host: string };
type ThreadIssueError =
  | IssueError
  | IssueService.IssueProjectNotFoundError
  | IssueThreadNotFoundError
  | IssueLinkFailedError;

const identityOf = ({ projectId, tracker, host, scope, key }: IssueIdentity): IssueIdentity => ({
  projectId,
  tracker,
  host,
  scope,
  key,
});

const linkFailure = (cause: Cause.Cause<Orchestrator.OrchestratorV2Error>) =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.failCause(
        Cause.fromReasons<IssueLinkFailedError>(cause.reasons.filter(Cause.isInterruptReason)),
      )
    : Effect.fail(new IssueLinkFailedError({ cause }));

export class ThreadIssueService extends Context.Service<
  ThreadIssueService,
  {
    /** Linking a linked issue is a no-op. */
    readonly link: (
      input: ThreadIssueTarget & { readonly source: ThreadIssueLinkSource },
    ) => Effect.Effect<
      IssueIdentity & { readonly url: string; readonly alreadyLinked: boolean },
      ThreadIssueError
    >;
    readonly unlink: (
      input: ThreadIssueTarget,
    ) => Effect.Effect<
      IssueIdentity & { readonly url?: string; readonly wasLinked: boolean },
      ThreadIssueError
    >;
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<
      ReadonlyArray<ThreadIssueLink>,
      IssueThreadNotFoundError | IssueLinkFailedError
    >;
    /** Every thread the issue is linked to, most recently active first. */
    readonly linkedThreads: (
      key: ThreadIssueKey,
    ) => Effect.Effect<IssueLinkedThreadsResult, IssueOperationError>;
  }
>()("cocode/orchestration-v2/ThreadIssueService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const issues = yield* IssueService.IssueService;
  const sql = yield* SqlClient.SqlClient;

  const commandId = (tag: string, threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:thread-issue-${tag}:${threadId}:${uuid}`)),
    );

  const requireThread = Effect.fn("ThreadIssueService.requireThread")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* orchestrator
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => new IssueLinkFailedError({ cause })));
    if (thread === null || thread.deletedAt !== null) {
      return yield* new IssueThreadNotFoundError({ threadId });
    }
    return thread;
  });

  const resolveTarget = Effect.fn("ThreadIssueService.resolveTarget")(function* (
    input: ThreadIssueTarget,
    threadProjectId: ProjectId,
  ) {
    const projectId = input.projectId ?? threadProjectId;
    if (input.issue.kind === "url") {
      const resolved = yield* issues.resolveUrl(input.issue.url, projectId);
      return {
        ref: identityOf(resolved),
        url: input.issue.url,
        verifiedIssue: resolved.issue,
        trackerlessProjectId:
          !resolved.writable && resolved.projectId !== projectId ? projectId : undefined,
      };
    }
    const scope = yield* issues
      .projectScope(projectId)
      .pipe(Effect.mapError(() => new IssueService.IssueProjectNotFoundError({ projectId })));
    return {
      ref: { ...scope, key: input.issue.key },
      url: undefined,
      verifiedIssue: undefined,
      trackerlessProjectId: undefined,
    };
  });

  const link: ThreadIssueService["Service"]["link"] = Effect.fn("ThreadIssueService.link")(
    function* (input) {
      const thread = yield* requireThread(input.threadId);
      const target = yield* resolveTarget(input, thread.projectId);
      if (target.trackerlessProjectId !== undefined) {
        return yield* new IssueOperationError({
          operation: "link",
          detail: `Project ${target.trackerlessProjectId} has no ${target.ref.host} issue tracker for ${target.ref.scope}.`,
        });
      }
      const issue = target.verifiedIssue ?? (yield* issues.detail(target.ref));
      const url = target.url ?? issue.url;
      const latest = yield* requireThread(thread.id);
      const alreadyLinked =
        latest.issues?.some((link) => threadIssueKeysEqual(link, target.ref)) === true;
      if (!alreadyLinked) {
        yield* orchestrator
          .dispatch({
            type: "thread.issue.link",
            commandId: yield* commandId("link", thread.id),
            threadId: thread.id,
            ...target.ref,
            url,
            displayKey: issue.displayKey,
            title: issue.title,
            source: input.source,
          })
          .pipe(Effect.catchCause(linkFailure));
      }
      return { ...target.ref, url, alreadyLinked };
    },
  );

  const unlink: ThreadIssueService["Service"]["unlink"] = Effect.fn("ThreadIssueService.unlink")(
    function* (input) {
      const thread = yield* requireThread(input.threadId);
      const { issue } = input;
      const projectId = input.projectId ?? (issue.kind === "key" ? thread.projectId : undefined);
      const eligible = (thread.issues ?? []).filter(
        (link) => projectId === undefined || link.projectId === projectId,
      );
      const matches = eligible.filter((link) =>
        issue.kind === "url" ? link.url === issue.url : link.key === issue.key,
      );
      if (matches.length > 1) {
        return yield* new IssueOperationError({
          operation: "unlinkIssue",
          detail: "More than one issue link matches. Pass its URL to specify which to remove.",
        });
      }
      const stored = matches[0];
      const target =
        stored === undefined
          ? yield* resolveTarget(input, thread.projectId)
          : { ref: identityOf(stored), url: stored.url };
      const existing = stored ?? eligible.find((link) => threadIssueKeysEqual(link, target.ref));
      if (existing === undefined) {
        return {
          ...target.ref,
          ...(target.url === undefined ? {} : { url: target.url }),
          wasLinked: false,
        };
      }
      const latest = yield* requireThread(thread.id);
      const wasLinked =
        latest.issues?.some(
          (link) => link.projectId === existing.projectId && threadIssueKeysEqual(link, existing),
        ) === true;
      if (wasLinked) {
        const { tracker, host, scope, key } = existing;
        yield* orchestrator
          .dispatch({
            type: "thread.issue.unlink",
            commandId: yield* commandId("unlink", thread.id),
            threadId: thread.id,
            tracker,
            host,
            scope,
            key,
          })
          .pipe(Effect.catchCause(linkFailure));
      }
      return { ...identityOf(existing), url: existing.url, wasLinked };
    },
  );

  const list = Effect.fn("ThreadIssueService.list")(function* (threadId: ThreadId) {
    const thread = yield* requireThread(threadId);
    return thread.issues ?? [];
  });

  const linkedThreads: ThreadIssueService["Service"]["linkedThreads"] = (key) =>
    listLinkedIssueThreads(key).pipe(Effect.provideService(SqlClient.SqlClient, sql));

  return ThreadIssueService.of({ link, unlink, list, linkedThreads });
});

export const layer = Layer.effect(ThreadIssueService, make);
