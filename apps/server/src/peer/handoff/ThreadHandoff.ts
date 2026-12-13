import {
  CommandId,
  type EnvironmentId,
  isDelegatedAppThread,
  isMovedThreadId,
  linkOriginIsFenced,
  MessageId,
  type OrchestratorMcpFailure,
  ThreadHandoffError,
  type ThreadHandoffCancelInput,
  MAX_HANDOFF_SUBAGENT_BRANCHES,
  type OrchestrationV2Subagent,
  type OrchestrationV2AppThread,
  type ProviderInstanceId,
  type OrchestrationV2ThreadHandoff,
  type OrchestratorMcpImportedMessage,
  type ProjectId,
  type ThreadGroup,
  type ThreadHandoffOption,
  type ThreadHandoffProjectChoice,
  type ThreadId,
  TurnItemId,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../../assets/AttachmentUpload.ts";
import { runtimeModeRank } from "../../mcp/delegatedTaskModes.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { AttachmentToolkit } from "../../mcp/toolkits/attachment/tools.ts";
import { PeerThreadImportToolkit, ProjectToolkit } from "../../mcp/toolkits/project/tools.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../../serverActivation.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { projectFolders } from "../../workspace/WorkspaceFolders.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import * as PeerLinks from "../PeerLinks.ts";
import * as HandoffGit from "./HandoffGit.ts";

/** What the thread there starts with, unless the move names its own. */
const DEFAULT_CONTINUATION =
  "This thread was just moved here from another machine, with its conversation and its uncommitted work. Continue where it left off.";

/**
 * Moves a thread to a linked environment with its conversation and git work. One copy stays
 * live: this one takes no turns while moving and only reads once moved; a failed move releases
 * it. An agent can only ask, with a card in its thread: the user accepts it and picks the
 * machine. Accepted mid-turn, it waits for the turn to end, and a message before then cancels.
 */
export class ThreadHandoff extends Context.Service<
  ThreadHandoff,
  {
    /** Where the thread can go: linked environments with a project of its repository. */
    readonly options: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadHandoffOption>, ThreadHandoffError>;
    /**
     * Shows a card in the calling agent's thread asking its user to move it. Nothing moves
     * until a client answers with `start`; `environmentId` is a suggestion the user may change.
     */
    readonly propose: (
      scope: McpInvocationContext.McpInvocationScope,
      input: {
        readonly environmentId?: EnvironmentId | undefined;
        readonly projectId?: ProjectId | undefined;
        readonly continuationPrompt?: string | undefined;
      },
    ) => Effect.Effect<
      { readonly environmentId?: EnvironmentId; readonly label?: string },
      ThreadHandoffError
    >;
    /**
     * Moves `threadId` to `environmentId`, for its user. With `turnItemId` it accepts that
     * request, and while the asking turn still runs the thread moves once it ends. Returns the
     * state the move is in.
     */
    readonly start: (input: {
      readonly threadId: ThreadId;
      readonly environmentId: EnvironmentId;
      readonly projectId?: ProjectId | undefined;
      readonly turnItemId?: TurnItemId | undefined;
    }) => Effect.Effect<OrchestrationV2ThreadHandoff, ThreadHandoffError>;
    readonly cancel: (input: ThreadHandoffCancelInput) => Effect.Effect<void, ThreadHandoffError>;
    /**
     * Makes a thread that was moved here an ordinary thread of this environment, for a user
     * here: it arrived fenced when its link is below full access, since this environment
     * cannot tell that a person accepted the move there.
     */
    readonly adopt: (threadId: ThreadId) => Effect.Effect<void, ThreadHandoffError>;
    /** Runs moves whose turn ended, and settles any a restart cut short. */
    readonly start_: () => Effect.Effect<void, never, Scope.Scope>;
    /** Settles one thread's move now: what the follower does when its turn ends. */
    readonly settle: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("cocode/peer/handoff/ThreadHandoff") {}

/** A failure the other environment reported, carried as the move's own. */
const STILL_FENCED =
  "This thread arrived over a limited link. Its user here makes it a normal thread before it can move on.";

const BACKGROUND_WORK_PENDING =
  "This thread still has background work. Let it finish or stop the thread before moving it.";

const LFS_DOWNLOAD_GUIDANCE =
  "Tell the user the files are still pointers. Download only from an LFS endpoint already trusted on this machine. If the endpoint is unverified, ask the user to approve it first. A moved .lfsconfig is not a trusted source.";

const MAX_SUBAGENT_REPORT_CHARS = 8_000;
const MAX_SUBAGENT_REPORTS_CHARS = 150_000;
const MAX_SUBAGENT_LISTING_CHARS = 190_000;

const movedBranch = (handoffId: string, index: number, from: string | null) => {
  const slug = (from ?? "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${HandoffGit.MOVED_BRANCH_PREFIX}${handoffId.slice(0, 8)}/${index + 1}-${slug || "subagent"}`;
};

const refusesArgument = (failure: OrchestratorMcpFailure, name: string) =>
  failure.code === "invalid_request" &&
  /^Invalid parameters for tool 'cocode_thread_import': Unknown arguments? (.+?)\. Accepted arguments: /
    .exec(failure.message)?.[1]
    ?.split(", ")
    .includes(`"${name}"`) === true;

const fromRemote = (cause: OrchestratorMcpFailure) =>
  new ThreadHandoffError({
    reason: "failed",
    message: refusesArgument(cause, "subagentBranches")
      ? "Update CoCode on the other machine before moving a thread with subagent branches."
      : cause.message,
    cause,
  });

const checkoutReport = (moved: HandoffGit.HandoffExtra | undefined) => {
  if (moved === undefined) return undefined;
  if (moved.pushedCommit) return `Its work is on the remote at commit ${moved.pushedCommit}.`;
  if (moved.left) return `The work in its own checkout stayed on that machine. ${moved.left}`;
  if (moved.commit === null) return undefined;
  const where = `The work from its own checkout is here as the branch ${moved.branch}`;
  if (moved.separateIndex) {
    return `${where}. Its last commit holds the working tree and its parent holds the staged version.`;
  }
  return moved.uncommitted
    ? `${where}, whose last commit holds what was uncommitted when the thread moved.`
    : `${where}.`;
};

const reportMessages = (summary: string, sections: ReadonlyArray<string>) => {
  const reports = [summary];
  let bytes = Buffer.byteLength(JSON.stringify(summary));
  for (const section of sections) {
    const size = Buffer.byteLength(JSON.stringify(section)) + 4;
    if (bytes + size > 12_000) {
      reports.push(section);
      bytes = size;
    } else {
      const previous = reports.pop() ?? "";
      reports.push(`${previous}\n\n${section}`);
      bytes += size;
    }
  }
  return reports;
};

const make = Effect.gen(function* () {
  const handoffs = yield* Scope.Scope;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const git = yield* HandoffGit.HandoffGit;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );

  const scopeFor = (thread: {
    readonly id: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
  }): McpInvocationContext.McpThreadInvocationScope => ({
    environmentId: hereId,
    requestNamespace: `handoff:${thread.id}`,
    thread: {
      threadId: thread.id,
      providerSessionId: `handoff:${thread.id}`,
      providerInstanceId: thread.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  });

  const setHandoff = (
    threadId: ThreadId,
    expected: OrchestrationV2ThreadHandoff | undefined,
    handoff: OrchestrationV2ThreadHandoff | null,
    step: string,
    acceptRequestId?: TurnItemId,
  ) =>
    threads
      .dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make(
          `command:handoff:${threadId}:${handoff?.handoffId ?? expected?.handoffId ?? "clear"}:${step}`,
        ),
        threadId,
        expected: expected?.state ?? null,
        ...(expected === undefined ? {} : { expectedHandoffId: expected.handoffId }),
        handoff,
        ...(acceptRequestId === undefined ? {} : { acceptRequestId }),
      })
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          (error) =>
            new ThreadHandoffError({
              reason: "refused",
              message:
                (error._tag === "OrchestratorDispatchError" ||
                  error._tag === "OrchestratorCommandRejectedError") &&
                typeof error.cause === "string"
                  ? error.cause
                  : error.message,
              cause: error,
            }),
        ),
      );

  const failMove = Effect.fn("ThreadHandoff.failMove")(function* (
    threadId: ThreadId,
    expected: OrchestrationV2ThreadHandoff,
    failed: Extract<OrchestrationV2ThreadHandoff, { readonly state: "failed" }>,
  ) {
    yield* setHandoff(threadId, expected, failed, "failed");
    yield* Effect.gen(function* () {
      const records = yield* threads.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["handoff_request"],
        messageRoles: [],
      });
      const asked = records.turnItems.some(
        (item) =>
          item.type === "handoff_request" &&
          item.acceptedHandoffId === failed.handoffId &&
          item.failure !== undefined,
      );
      if (!asked || records.thread.archivedAt !== null || records.thread.deletedAt !== null) {
        return;
      }
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:handoff:${threadId}:${failed.handoffId}:tell-agent`),
        threadId,
        messageId: MessageId.make(`message:handoff-failed:${failed.handoffId}`),
        text: `The user accepted moving this thread to ${failed.label}, but the move failed. ${failed.lastError} The thread stays here.`,
        notification: {
          source: { kind: "background_task" },
          outcome: "failed",
          summary: `Could not move to ${failed.label}`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not report a failed move to the requesting agent", {
          threadId,
          cause,
        }),
      ),
    );
  });

  const inspectRemoteProject = Effect.fn("ThreadHandoff.inspectRemoteProject")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) {
    const here = yield* projects.getById(projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    // The project's own identity reads blank while its cache is cold.
    const key =
      here === undefined
        ? undefined
        : (yield* repositoryIdentities.resolve(here.workspaceRoot))?.canonicalKey;
    if (key === undefined) {
      return {
        projectId: null,
        projectSelectionRequired: true,
        reason: "Choose the destination project for this thread.",
      } as const;
    }
    const matchesById = new Map<ProjectId, ThreadHandoffProjectChoice>();
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: {
        readonly projects: ReadonlyArray<
          ThreadHandoffProjectChoice & {
            readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
          }
        >;
        readonly nextCursor: number | null;
      } = yield* forwarding
        .call(scope, ProjectToolkit.tools.cocode_project_list, environmentId, {
          limit: 100,
          cursor,
        })
        .pipe(Effect.mapError(fromRemote));
      for (const { id, title, workspaceRoot, repositoryIdentity } of page.projects) {
        if (repositoryIdentity?.canonicalKey === key) {
          matchesById.set(id, { id, title, workspaceRoot });
        }
      }
      cursor = page.nextCursor;
    }
    const matches = [...matchesById.values()];
    const [match] = matches;
    if (match !== undefined && matches.length === 1) {
      return { projectId: match.id, reason: null } as const;
    }
    return {
      projectId: null,
      projectSelectionRequired: true,
      reason:
        matches.length === 0
          ? `No project there has this repository (${key}). Add it there first.`
          : `Several projects there have this repository; pick one: ${matches.map((p) => p.title).join(", ")}.`,
      ...(matches.length > 1 ? { projectChoices: matches } : {}),
    } as const;
  });

  /** The project there with this thread's repository, or the one named. */
  const remoteProject = Effect.fn("ThreadHandoff.remoteProject")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    requested: ProjectId | undefined,
  ) {
    if (requested !== undefined) return requested;
    const match = yield* inspectRemoteProject(scope, environmentId, projectId);
    if (match.projectId !== null) return match.projectId;
    return yield* new ThreadHandoffError({ reason: "project_required", message: match.reason });
  });

  const resolveDestination = Effect.fn("ThreadHandoff.resolveDestination")(function* (
    environmentId: EnvironmentId,
  ) {
    const resolved = yield* links
      .resolve(environmentId)
      .pipe(
        Effect.mapError(
          (cause) => new ThreadHandoffError({ reason: "refused", message: cause.message, cause }),
        ),
      );
    if (resolved.link.access === "read-only") {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: "This link is read-only.",
      });
    }
    if (resolved.capabilities.threadImport !== true) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: "Update the linked environment to continue threads there.",
      });
    }
    return { ...resolved, access: resolved.link.access };
  });

  const subagentsOf = Effect.fn("ThreadHandoff.subagentsOf")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    const unreadable = (cause: unknown) =>
      new ThreadHandoffError({
        reason: "failed",
        message: "The subagent work could not be read.",
        cause,
      });
    const records = yield* threads
      .getThreadRecords(thread.id, ["subagents"])
      .pipe(Effect.mapError(unreadable));
    const queue: Array<{ id: ThreadId; subagent: OrchestrationV2Subagent }> = [];
    const reports: OrchestrationV2Subagent[] = [];
    const seen = new Set([thread.id]);
    let unlisted = 0;
    const enqueue = (tasks: ReadonlyArray<OrchestrationV2Subagent>) => {
      for (const subagent of tasks.toReversed()) {
        const id = subagent.childThreadId;
        if (
          id !== null &&
          subagent.remoteChild === undefined &&
          !seen.has(id) &&
          queue.length < MAX_HANDOFF_SUBAGENT_BRANCHES
        ) {
          seen.add(id);
          queue.push({ id, subagent });
        } else if (reports.length < MAX_HANDOFF_SUBAGENT_BRANCHES) {
          reports.push(subagent);
        } else {
          unlisted++;
        }
      }
    };
    enqueue(records.subagents);
    const listed: Array<{
      subagent: OrchestrationV2Subagent;
      child?: OrchestrationV2AppThread;
      last?: string | undefined;
    }> = [];
    for (const { id, subagent } of queue) {
      const child = yield* projections.findThread(id).pipe(Effect.mapError(unreadable));
      if (
        child === null ||
        child.lineage.parentThreadId !== subagent.threadId ||
        child.lineage.relationshipToParent !== "subagent" ||
        child.projectId !== thread.projectId ||
        child.deletedAt !== null ||
        child.delegatedFrom != null ||
        (child.linkOrigin !== undefined && linkOriginIsFenced(child.linkOrigin))
      ) {
        listed.push({ subagent });
        continue;
      }
      const nested = yield* threads
        .getThreadRecords(id, ["messages", "subagents"], {
          messageRoles: ["assistant"],
          recentMessageLimit: 1,
        })
        .pipe(Effect.mapError(unreadable));
      enqueue(nested.subagents);
      listed.push({
        subagent,
        child,
        last: nested.messages.at(-1)?.text.trim().slice(0, MAX_SUBAGENT_REPORT_CHARS),
      });
    }
    const room = MAX_HANDOFF_SUBAGENT_BRANCHES - listed.length;
    for (const subagent of reports.slice(0, room)) listed.push({ subagent });
    return { listed, unlisted: unlisted + Math.max(0, reports.length - room) };
  });

  const subagentReports = (
    { listed, unlisted }: Effect.Success<ReturnType<typeof subagentsOf>>,
    extras: ReadonlyArray<HandoffGit.HandoffExtra>,
  ) => {
    if (listed.length === 0 && extras.length === 0) return [];
    const work = new Map(extras.map((extra) => [extra.cwd, extra]));
    let budget = MAX_SUBAGENT_REPORTS_CHARS;
    let listing = 0;
    let unfit = 0;
    const sections: Array<string> = [];
    for (const { subagent, child, last } of listed) {
      const moved = child?.worktreePath == null ? undefined : work.get(child.worktreePath);
      const heading = `${(subagent.title ?? child?.title ?? "Subagent").slice(0, 200)} (${subagent.status})`;
      const where = checkoutReport(moved);
      const task = subagent.prompt.trim();
      const said =
        subagent.result?.trim() || last || subagent.progress?.trim() || "It reported nothing.";
      const section =
        budget > 0
          ? [
              `## ${heading}`,
              `Task: ${task.slice(0, 2_000)}`,
              ...(where === undefined ? [] : [where]),
              said.slice(0, MAX_SUBAGENT_REPORT_CHARS),
            ].join("\n\n")
          : [`- ${heading}`, `Task: ${task.slice(0, 100)}`, `Report: ${said.slice(0, 160)}`, where]
              .filter(Boolean)
              .join(" ")
              .replace(/\s+/g, " ");
      if (listing + section.length > MAX_SUBAGENT_LISTING_CHARS) {
        unfit++;
        continue;
      }
      budget -= section.length;
      listing += section.length + 2;
      sections.push(section);
    }
    const branches = extras.flatMap((extra) =>
      extra.commit === null ? [] : [extra.branch + (extra.lfs ? " (Git LFS pointers)" : "")],
    );
    const missing = extras.flatMap((extra) =>
      extra.cwd === undefined && extra.left ? [`${extra.branch} stayed behind. ${extra.left}`] : [],
    );
    const names = branches.join(", ");
    const summary = [
      "Subagents this thread started before it moved stayed on the source machine. Their reports are in the imported conversation.",
      ...(names
        ? [
            names.length <= 4_000
              ? `Branches carried by this move: ${names}.`
              : `This move carried ${branches.length} branches. List them with git branch --list 'cocode/moved/*'.`,
          ]
        : []),
      ...(missing.length
        ? [`${missing.length} previously carried branches did not move this time.`]
        : []),
      ...(unlisted + unfit > 0
        ? [`${unlisted + unfit} subagents are not listed. Check the source machine for their work.`]
        : []),
    ].join("\n\n");
    const inventory = names.length > 4_000 ? branches.map((branch) => `- ${branch}`) : [];
    return reportMessages(summary, [...sections, ...missing, ...inventory]);
  };

  const conversation = (threadId: ThreadId, reports: ReadonlyArray<string>) =>
    threads
      .getThreadRecords(threadId, ["messages"], {
        messageRoles: ["user", "assistant"],
        recentMessageLimit: 2_000,
      })
      .pipe(
        Effect.flatMap((records) =>
          DateTime.now.pipe(
            Effect.map((now) => {
              const messages: Array<OrchestratorMcpImportedMessage> = reports.map((text) => ({
                role: "assistant",
                text,
                createdAt: DateTime.formatIso(now),
              }));
              let bytes = messages.reduce(
                (sum, message) => sum + Buffer.byteLength(JSON.stringify(message)) + 1,
                0,
              );
              for (const message of records.messages.toReversed()) {
                if (messages.length === 2_000) break;
                if (
                  message.streaming ||
                  message.notification !== undefined ||
                  message.delegatedCompletion !== undefined ||
                  message.text.trim() === ""
                )
                  continue;
                const imported: OrchestratorMcpImportedMessage = {
                  role: message.role === "user" ? "user" : "assistant",
                  text: message.text.slice(0, 200_000),
                  createdAt: DateTime.formatIso(message.createdAt),
                };
                bytes += Buffer.byteLength(JSON.stringify(imported)) + 1;
                if (bytes > 4 * 1024 * 1024) break;
                messages.push(imported);
              }
              return messages.toReversed();
            }),
          ),
        ),
        Effect.mapError(
          () =>
            new ThreadHandoffError({
              reason: "failed",
              message: "The conversation could not be read.",
            }),
        ),
      );

  /** Uploads the bundle there through its signed upload route. */
  const upload = Effect.fn("ThreadHandoff.upload")(function* (
    scope: McpInvocationContext.McpThreadInvocationScope,
    environmentId: EnvironmentId,
    packed: HandoffGit.HandoffPackage,
  ) {
    const prepared = yield* forwarding
      .call(scope, AttachmentToolkit.tools.cocode_attachment_prepare_upload, environmentId, {
        upload: {
          type: "file",
          name: `${packed.snapshot.slice(0, 12)}.bundle`,
          mimeType: "application/x-git-bundle",
          sizeBytes: packed.bundleBytes,
        },
      })
      .pipe(Effect.mapError(fromRemote));
    const resolved = yield* links
      .resolve(environmentId)
      .pipe(
        Effect.mapError(
          (error) => new ThreadHandoffError({ reason: "failed", message: error.message }),
        ),
      );
    const uploadUrl = URL.parse(prepared.relativeUrl, resolved.url);
    if (
      uploadUrl === null ||
      uploadUrl.origin !== new URL(resolved.url).origin ||
      !uploadUrl.pathname.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`)
    ) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: "The linked environment returned an invalid upload address.",
      });
    }
    const bytes = yield* fileSystem.readFile(packed.bundlePath).pipe(
      Effect.mapError(
        () =>
          new ThreadHandoffError({
            reason: "failed",
            message: "The bundle could not be read.",
          }),
      ),
    );
    const response = yield* httpClient
      .execute(
        HttpClientRequest.post(uploadUrl).pipe(
          HttpClientRequest.setBody(HttpBody.uint8Array(bytes, "application/x-git-bundle")),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.mapError(
          () =>
            new ThreadHandoffError({
              reason: "failed",
              message: "The linked environment stopped answering mid-upload.",
            }),
        ),
      );
    if (response.status !== 204) {
      // The route answers a refusal with its reason as text.
      const detail = (yield* response.text.pipe(Effect.orElseSucceed(() => ""))).trim();
      return yield* new ThreadHandoffError({
        reason: "failed",
        message: `The linked environment refused the upload (HTTP ${response.status})${
          detail === "" ? "." : `: ${detail.slice(0, 300)}`
        }`,
      });
    }
    return prepared.attachmentId;
  });

  /** The move itself, from `departing`: package, send, import, then mark departed. */
  const recovering = new Map<ThreadId, string>();
  const departOnce = Effect.fn("ThreadHandoff.depart")(function* (
    thread: OrchestrationV2AppThread,
    handoff: Extract<OrchestrationV2ThreadHandoff, { state: "departing" }>,
  ) {
    const threadId = thread.id;
    const stopRecovering = () => {
      if (recovering.get(threadId) === handoff.handoffId) recovering.delete(threadId);
    };
    let uncertain = handoff.confirmingImport === true;
    if (uncertain) recovering.set(threadId, handoff.handoffId);
    const scope = scopeFor(thread);
    const result = yield* Effect.gen(function* () {
      yield* requireLinks;
      const { access } = yield* resolveDestination(handoff.environmentId);
      const runtimeMode =
        runtimeModeRank(thread.runtimeMode) <= runtimeModeRank(access)
          ? thread.runtimeMode
          : access;
      const projectId = yield* remoteProject(
        scope,
        handoff.environmentId,
        thread.projectId,
        handoff.projectId,
      );
      const project = yield* projects.getById(thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const cwd = thread.worktreePath ?? project?.workspaceRoot;
      if (cwd === undefined) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "The source project is no longer available.",
        });
      }
      const sharing = yield* projections
        .getShellSnapshot(
          thread.worktreePath === null
            ? { projectId: thread.projectId }
            : { worktreePath: thread.worktreePath },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new ThreadHandoffError({
                reason: "failed",
                message: "The source checkout's other threads could not be read.",
                cause,
              }),
          ),
        );
      if (
        sharing.threads.some(
          (other) =>
            other.id !== thread.id &&
            other.worktreePath === thread.worktreePath &&
            (other.activeRunId !== null || (other.pendingBackgroundTasks?.length ?? 0) > 0),
        )
      ) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "Another thread still has work running in this checkout.",
        });
      }
      const taskFolder =
        thread.worktreePath === null || handoff.confirmingImport === true
          ? null
          : yield* taskFolders
              .find(thread.worktreePath)
              .pipe(
                Effect.mapError(
                  (error) => new ThreadHandoffError({ reason: "refused", message: error.message }),
                ),
              );
      const trackedFolders =
        handoff.confirmingImport === true
          ? []
          : taskFolder !== null
            ? taskFolder.repositories.map(({ worktreePath, name }) => ({
                path: worktreePath,
                name,
              }))
            : project !== undefined && cwd === project.workspaceRoot
              ? yield* projectFolders({
                  workspaceRoot: project.workspaceRoot,
                  trackedFolders: project.trackedFolders ?? [],
                }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                )
              : [];
      const subagents = yield* subagentsOf(thread);
      const checkouts = new Map<string, string>();
      for (const { child } of subagents.listed) {
        if (
          child?.worktreePath == null ||
          child.worktreePath === cwd ||
          checkouts.has(child.worktreePath)
        )
          continue;
        if (!handoff.confirmingImport) {
          const checkout = yield* projections
            .getShellSnapshot({ worktreePath: child.worktreePath })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ThreadHandoffError({
                    reason: "failed",
                    message: "The subagent checkout could not be read.",
                    cause,
                  }),
              ),
            );
          if (
            checkout.threads.some(
              (other) =>
                other.activeRunId !== null || (other.pendingBackgroundTasks?.length ?? 0) > 0,
            )
          ) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: BACKGROUND_WORK_PENDING,
            });
          }
        }
        checkouts.set(
          child.worktreePath,
          movedBranch(handoff.handoffId, checkouts.size, child.branch),
        );
      }
      const requested = [
        ...(thread.movedSubagentBranches ?? []).map((branch) => ({ branch })),
        ...[...checkouts].map(([cwd, branch]) => ({ cwd, branch })),
      ];
      const { sentBundle, extras } = yield* Effect.gen(function* () {
        const tempDir = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "cocode-handoff-" })
          .pipe(
            Effect.mapError(
              () =>
                new ThreadHandoffError({
                  reason: "failed",
                  message: "No temp space for the move.",
                }),
            ),
          );
        const packed = yield* git
          .pack({
            cwd,
            handoffId: handoff.handoffId,
            outDir: tempDir,
            trackedFolders,
            extras: requested,
          })
          .pipe(
            Effect.mapError(
              (error) => new ThreadHandoffError({ reason: "refused", message: error.message }),
            ),
          );
        const attachmentId = yield* upload(scope, handoff.environmentId, packed);
        const subagentBranches = packed.extras.flatMap(({ branch, commit }) =>
          commit === null ? [] : [{ branch, commit }],
        );
        const sentBundle = {
          attachmentId,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
          ...(subagentBranches.length === 0 ? {} : { subagentBranches }),
          ...(packed.lfs ? { lfs: true } : {}),
          ...(packed.extras.some((extra) => extra.commit !== null && extra.lfs)
            ? { branchLfs: true }
            : {}),
        };
        return { sentBundle, extras: packed.extras };
      }).pipe(
        Effect.catch((error) =>
          handoff.confirmingImport && handoff.sentBundle !== undefined
            ? Effect.succeed({ sentBundle: handoff.sentBundle, extras: [] })
            : Effect.fail(error),
        ),
      );
      const { subagentBranches, lfs, branchLfs, ...bundle } = sentBundle;
      const continuation = handoff.continuationPrompt ?? DEFAULT_CONTINUATION;
      const lfsNotice = lfs
        ? ` Git LFS files in this checkout arrived as pointers. ${LFS_DOWNLOAD_GUIDANCE}`
        : branchLfs
          ? ` Some moved subagent branches contain Git LFS pointers. ${LFS_DOWNLOAD_GUIDANCE}`
          : "";
      const importArgs = {
        source: {
          environmentId: hereId,
          threadId,
          handoffId: handoff.handoffId,
        },
        projectId,
        title: thread.title,
        modelSelection: thread.modelSelection,
        runtimeMode,
        interactionMode: thread.interactionMode,
        messages: yield* conversation(threadId, subagentReports(subagents, extras)),
        continuationPrompt: continuation.slice(0, 120_000 - lfsNotice.length) + lfsNotice,
        ...(subagentBranches === undefined ? {} : { subagentBranches }),
        bundle,
      };
      const importWith = (args: typeof importArgs & { readonly group?: ThreadGroup }) =>
        forwarding
          .call(
            scope,
            PeerThreadImportToolkit.tools.cocode_thread_import,
            handoff.environmentId,
            args,
          )
          .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
      const importThere = thread.group
        ? importWith({ ...importArgs, group: thread.group }).pipe(
            Effect.catchIf(
              (error) =>
                refusesArgument(error, "group") && !refusesArgument(error, "subagentBranches"),
              () => importWith(importArgs),
            ),
          )
        : importWith(importArgs);
      // Persist the fence before sending an import whose reply may be lost.
      if (handoff.confirmingImport !== true) {
        yield* setHandoff(
          threadId,
          handoff,
          { ...handoff, confirmingImport: true, sentBundle },
          "confirming-import",
        ).pipe(
          Effect.tap(() => Effect.sync(() => recovering.set(threadId, handoff.handoffId))),
          Effect.uninterruptible,
        );
      }
      const reply = yield* Effect.result(importThere);
      if (reply._tag === "Success") return reply.success;
      if (reply.failure.code !== "orchestration_error") {
        if (reply.failure.unimportedHandoffId === handoff.handoffId) uncertain = false;
        return yield* fromRemote(reply.failure);
      }
      uncertain = true;
      return yield* importThere.pipe(
        Effect.mapError((retryFailure) => {
          if (retryFailure.unimportedHandoffId === handoff.handoffId) uncertain = false;
          return fromRemote(reply.failure);
        }),
      );
    }).pipe(Effect.scoped, Effect.result);
    if (result._tag === "Failure") {
      if (uncertain) return yield* result.failure;
      yield* failMove(threadId, handoff, {
        state: "failed",
        handoffId: handoff.handoffId,
        environmentId: handoff.environmentId,
        label: handoff.label,
        lastError: result.failure.message,
      });
      stopRecovering();
      return yield* result.failure;
    }
    const departed: OrchestrationV2ThreadHandoff = {
      state: "departed",
      handoffId: handoff.handoffId,
      environmentId: handoff.environmentId,
      label: handoff.label,
      threadId: result.success.threadId,
    };
    yield* setHandoff(threadId, handoff, departed, "departed");
    stopRecovering();
    return departed;
  });

  // A turn ending mid-move, or the startup sweep, would otherwise pack and send a second time.
  const departing = new Set<string>();
  const depart = Effect.fn("ThreadHandoff.departCurrent")(function* (threadId: ThreadId) {
    const { thread } = yield* threads
      .getThreadRecords(threadId, [])
      .pipe(
        Effect.mapError(
          () =>
            new ThreadHandoffError({ reason: "not_found", message: "The thread was not found." }),
        ),
      );
    const handoff = thread.handoff;
    if (handoff?.state !== "departing") {
      recovering.delete(threadId);
      return handoff;
    }
    const { handoffId } = handoff;
    if (departing.has(handoffId)) return undefined;
    departing.add(handoffId);
    return yield* departOnce(thread, handoff).pipe(
      Effect.ensuring(Effect.sync(() => departing.delete(handoffId))),
    );
  });

  const backgroundWorkPending = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => (shell?.pendingBackgroundTasks?.length ?? 0) > 0),
      Effect.mapError(notFound),
    );

  const requireLinks = links.enabled.pipe(
    Effect.flatMap((enabled) =>
      enabled ? Effect.void : Effect.fail(fromRemote(PeerForwarding.linkedEnvironmentsOff)),
    ),
  );

  const checkSource = Effect.fn("ThreadHandoff.checkSource")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    if (thread.deletedAt !== null) return yield* notFound();
    if (thread.archivedAt !== null) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: "Unarchive the thread to move it.",
      });
    }
    if (
      isDelegatedAppThread(thread) ||
      thread.workflowRun != null ||
      thread.lineage.sideChat === true
    ) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: "Threads attached to another thread or workflow cannot move.",
      });
    }
    if (thread.linkOrigin !== undefined && linkOriginIsFenced(thread.linkOrigin)) {
      return yield* new ThreadHandoffError({ reason: "refused", message: STILL_FENCED });
    }
  });

  const options: ThreadHandoff["Service"]["options"] = Effect.fn("ThreadHandoff.options")(
    function* (threadId) {
      yield* requireLinks;
      const records = yield* threads
        .getThreadRecords(threadId, [])
        .pipe(
          Effect.mapError(
            () =>
              new ThreadHandoffError({ reason: "not_found", message: "The thread was not found." }),
          ),
        );
      const listed = yield* links.list.pipe(
        Effect.mapError(
          (cause) => new ThreadHandoffError({ reason: "failed", message: cause.message, cause }),
        ),
      );
      const cwd =
        records.thread.worktreePath ??
        (yield* projects.getById(records.thread.projectId).pipe(
          Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
          Effect.orElseSucceed(() => undefined),
        ));
      const notGit = cwd !== undefined && !(yield* git.canPack(cwd));
      return yield* Effect.forEach(
        listed,
        (link) =>
          Effect.gen(function* () {
            const destination = { environmentId: link.environmentId, label: link.label };
            if (link.status !== "reachable" || link.access === "read-only") {
              return {
                ...destination,
                projectId: null,
                reason:
                  link.status === "expired"
                    ? "The link expired."
                    : link.status !== "reachable"
                      ? "Not answering right now."
                      : "This link is read-only, so nothing can be moved over it.",
              };
            }
            if (notGit) {
              return {
                ...destination,
                projectId: null,
                reason:
                  "This thread's folder is not a Git repository with a commit, so it cannot move.",
              };
            }
            return yield* resolveDestination(link.environmentId).pipe(
              Effect.andThen(
                inspectRemoteProject(
                  scopeFor(records.thread),
                  link.environmentId,
                  records.thread.projectId,
                ),
              ),
              Effect.map((match) => ({ ...destination, ...match })),
              Effect.catch((error) =>
                Effect.succeed({ ...destination, projectId: null, reason: error.message }),
              ),
            );
          }),
        { concurrency: 4 },
      );
    },
  );

  const notFound = () =>
    new ThreadHandoffError({ reason: "not_found", message: "The thread was not found." });

  const requestCards = (threadId: ThreadId) =>
    threads
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["handoff_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.map((records) =>
          records.turnItems.flatMap((item) =>
            item.type === "handoff_request" && item.runId !== null && item.nodeId !== null
              ? [{ ...item, runId: item.runId, nodeId: item.nodeId }]
              : [],
          ),
        ),
        Effect.mapError(notFound),
      );
  type RequestCard = Effect.Success<ReturnType<typeof requestCards>>[number];

  const recordRequest = (
    card: Pick<
      RequestCard,
      "id" | "threadId" | "runId" | "nodeId" | "environmentId" | "label" | "projectId"
    > & { readonly continuationPrompt?: string | undefined },
    handoffStatus: RequestCard["handoffStatus"],
  ) =>
    threads
      .dispatch({
        type: "handoff_request.record",
        commandId: CommandId.make(`handoff-request:${card.id}:${handoffStatus}`),
        threadId: card.threadId,
        runId: card.runId,
        nodeId: card.nodeId,
        turnItemId: card.id,
        ...(card.environmentId === undefined ? {} : { environmentId: card.environmentId }),
        ...(card.label === undefined ? {} : { label: card.label }),
        ...(card.projectId === undefined ? {} : { projectId: card.projectId }),
        ...(card.continuationPrompt === undefined
          ? {}
          : { continuationPrompt: card.continuationPrompt }),
        handoffStatus,
      })
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          (error) => new ThreadHandoffError({ reason: "refused", message: error.message }),
        ),
      );

  /** Ends requests still open, which a newer request or a move by other means replaces. */
  const closeOpenRequests = (threadId: ThreadId) =>
    requestCards(threadId).pipe(
      Effect.flatMap((cards) =>
        Effect.forEach(
          cards.filter((card) => card.handoffStatus === "pending"),
          (card) => recordRequest(card, "cancelled"),
          { discard: true },
        ),
      ),
    );

  const propose: ThreadHandoff["Service"]["propose"] = Effect.fn("ThreadHandoff.propose")(
    function* (scope, input) {
      yield* requireLinks;
      if (scope.thread === undefined || scope.thread.subagent === true) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "Only an agent running in a CoCode thread can ask to move it.",
        });
      }
      const threadId = scope.thread.threadId;
      const records = yield* threads
        .getThreadRecords(threadId, ["runs"], { messageRoles: [] })
        .pipe(Effect.mapError(notFound));
      const thread = records.thread;
      yield* checkSource(thread);
      const current = thread.handoff?.state ?? null;
      if (current === "pending" || current === "departing" || current === "departed") {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: `This thread's move is already ${current}.`,
        });
      }
      // The card belongs to the turn that asks, as a link or secret request does.
      const run = ThreadManagement.latestActiveRun(records);
      if (
        run === undefined ||
        run.rootNodeId === null ||
        run.providerInstanceId !== scope.thread.providerInstanceId
      ) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "Asking to move a thread requires an active run of that thread's own agent.",
        });
      }
      const suggested =
        input.environmentId === undefined
          ? undefined
          : yield* links.get(input.environmentId).pipe(
              Effect.map(Option.getOrUndefined),
              Effect.orElseSucceed(() => undefined),
            );
      const suggestion =
        input.environmentId === undefined
          ? {}
          : {
              environmentId: input.environmentId,
              ...(suggested === undefined ? {} : { label: suggested.label }),
              ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
            };
      yield* closeOpenRequests(threadId);
      yield* recordRequest(
        {
          id: TurnItemId.make(
            `turn-item:handoff-request:${(yield* random.uuidV4()).replaceAll("-", "")}`,
          ),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          ...suggestion,
          continuationPrompt: input.continuationPrompt,
        },
        "pending",
      );
      return suggestion;
    },
  );

  const start: ThreadHandoff["Service"]["start"] = Effect.fn("ThreadHandoff.start")(
    function* (input) {
      yield* requireLinks;
      const records = yield* threads
        .getThreadRecords(input.threadId, ["runs"])
        .pipe(Effect.mapError(notFound));
      const thread = records.thread;
      yield* checkSource(thread);
      const current = thread.handoff?.state ?? null;
      if (current === "pending" || current === "departing" || current === "departed") {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: `This thread's move is already ${current}.`,
        });
      }
      const request =
        input.turnItemId === undefined
          ? undefined
          : (yield* requestCards(input.threadId)).find((card) => card.id === input.turnItemId);
      if (input.turnItemId !== undefined && request?.handoffStatus !== "pending") {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "This request to move the thread was already answered.",
        });
      }
      const { link } = yield* resolveDestination(input.environmentId);
      // The project the agent named holds only for the machine it suggested.
      const projectHint =
        input.projectId ??
        (request?.environmentId === input.environmentId ? request.projectId : undefined);
      // Resolved once and kept, so a restart mid-move lands in the same project.
      const projectId = yield* remoteProject(
        scopeFor(thread),
        input.environmentId,
        thread.projectId,
        projectHint,
      );
      const handoffId = (yield* random.uuidV4()).replaceAll("-", "");
      const busy = records.runs.some(
        (run) => ThreadManagement.isActiveRun(run) || run.status === "queued",
      );
      const base = {
        handoffId,
        environmentId: input.environmentId,
        label: link.label,
        projectId,
        ...(request?.continuationPrompt === undefined
          ? {}
          : { continuationPrompt: request.continuationPrompt }),
      };
      // Once the move starts, the server owns it even if the client stops waiting.
      return yield* Effect.gen(function* () {
        if (busy) {
          // The agent that asked is still in its turn; anything else the user stops first.
          if (request === undefined) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: "The thread is running a turn. Stop it, then move it.",
            });
          }
          const pending: OrchestrationV2ThreadHandoff = {
            state: "pending",
            ...base,
            acceptedAt: DateTime.formatIso(yield* DateTime.now),
          };
          yield* setHandoff(input.threadId, thread.handoff, pending, "pending", request.id);
          // The turn may have ended while the other machine was asked about its projects.
          yield* settle(input.threadId);
          const settled = yield* threads
            .getThreadRecords(input.threadId, [])
            .pipe(Effect.mapError(notFound));
          if (settled.thread.handoff === undefined) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: "A message sent in the meantime keeps this thread here.",
            });
          }
          return settled.thread.handoff;
        }
        if (yield* backgroundWorkPending(input.threadId)) {
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: BACKGROUND_WORK_PENDING,
          });
        }
        const moving: OrchestrationV2ThreadHandoff = { state: "departing", ...base };
        yield* setHandoff(input.threadId, thread.handoff, moving, "departing", request?.id);
        if (request === undefined) {
          yield* closeOpenRequests(input.threadId).pipe(Effect.ignoreCause({ log: true }));
        }
        return (yield* depart(input.threadId)) ?? moving;
      }).pipe(Effect.forkIn(handoffs), Effect.flatMap(Fiber.join));
    },
  );

  const cancel: ThreadHandoff["Service"]["cancel"] = Effect.fn("ThreadHandoff.cancel")(
    function* (input) {
      if (input.turnItemId !== undefined) {
        const request = (yield* requestCards(input.threadId)).find(
          (card) => card.id === input.turnItemId,
        );
        if (request?.handoffStatus !== "pending") {
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: "This request to move the thread was already answered.",
          });
        }
        return yield* recordRequest(request, "declined");
      }
      const { thread } = yield* threads
        .getThreadRecords(input.threadId, [])
        .pipe(Effect.mapError(notFound));
      const handoff = thread.handoff;
      if (input.handoffId !== undefined) {
        if (handoff?.state !== "failed" || handoff.handoffId !== input.handoffId) {
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: "This failed move is no longer current.",
          });
        }
        return yield* setHandoff(input.threadId, handoff, null, "dismiss");
      }
      if (handoff?.state !== "pending") {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "This thread has no move to cancel.",
        });
      }
      yield* setHandoff(input.threadId, handoff, null, "cancel");
    },
  );

  const adopt: ThreadHandoff["Service"]["adopt"] = Effect.fn("ThreadHandoff.adopt")(
    function* (threadId) {
      const { thread } = yield* threads
        .getThreadRecords(threadId, [])
        .pipe(Effect.mapError(notFound));
      if (!isMovedThreadId(thread.id) || thread.linkOrigin === undefined) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "This thread was not moved here from a linked environment.",
        });
      }
      yield* threads
        .dispatch({
          type: "thread.link-origin.adopt",
          commandId: CommandId.make(`command:handoff:${threadId}:adopt`),
          threadId,
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(
            (error) => new ThreadHandoffError({ reason: "refused", message: error.message }),
          ),
        );
    },
  );

  /** A pending move whose turn ended departs; one a restart cut short is settled. */
  const settle = Effect.fn("ThreadHandoff.settle")(
    function* (threadId: ThreadId) {
      // Every ended turn settles its thread; read history only when a move is pending.
      const shell = yield* threads.getThreadRecords(threadId, []);
      if (shell.thread.handoff === undefined) return;
      if (shell.thread.handoff.state === "pending") {
        const records = yield* threads.getThreadRecords(threadId, ["runs", "messages"], {
          messageRoles: ["user"],
        });
        const handoff = records.thread.handoff;
        if (handoff?.state !== "pending") return;
        const live = records.runs.some(ThreadManagement.isActiveRun);
        if (live) return;
        const asked =
          (handoff.acceptedAt === undefined
            ? undefined
            : Option.getOrUndefined(DateTime.make(handoff.acceptedAt))) ??
          records.runs.at(-1)?.requestedAt;
        const writtenSince = records.messages.some(
          (message) => asked !== undefined && DateTime.isGreaterThan(message.createdAt, asked),
        );
        if (writtenSince || records.runs.some((run) => run.status === "queued")) {
          yield* setHandoff(threadId, handoff, null, "cancel-by-user");
          return;
        }
        if (yield* backgroundWorkPending(threadId)) {
          const { acceptedAt: _a, projectId: _p, continuationPrompt: _c, ...failed } = handoff;
          yield* failMove(threadId, handoff, {
            ...failed,
            state: "failed",
            lastError: BACKGROUND_WORK_PENDING,
          });
          return;
        }
        const { acceptedAt: _accepted, ...moving } = handoff;
        yield* setHandoff(threadId, handoff, { ...moving, state: "departing" }, "departing");
      }
      const now = yield* threads.getThreadRecords(threadId, []);
      if (now.thread.handoff?.state === "departing") {
        yield* depart(threadId).pipe(Effect.ignoreCause({ log: true }));
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  const start_: ThreadHandoff["Service"]["start_"] = () =>
    forkParked(
      Effect.gen(function* () {
        const snapshot = yield* projections.getShellSnapshot().pipe(Effect.option);
        // Moves a restart cut short, or that were waiting for a turn that ended meanwhile.
        yield* Effect.forEach(
          Option.match(snapshot, {
            onNone: () => [],
            onSome: (shells) =>
              shells.threads.filter(
                (shell) =>
                  shell.handoff?.state === "pending" || shell.handoff?.state === "departing",
              ),
          }),
          (shell) => settle(shell.id).pipe(Effect.forkIn(handoffs)),
          { discard: true },
        );
        const ended = Option.match(snapshot, {
          onNone: () => threads.streamDomainEvents,
          onSome: ({ snapshotSequence }) => threads.streamDomainEventsFrom(snapshotSequence),
        });
        yield* ended.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
                event.payload.status,
              ),
          ),
          Stream.map((event) => event.threadId),
          Stream.merge(
            Stream.tick("30 seconds").pipe(
              Stream.flatMap(() => Stream.fromIterable([...recovering.keys()])),
            ),
          ),
          Stream.runForEach((threadId) => settle(threadId).pipe(Effect.forkIn(handoffs))),
        );
      }).pipe(Effect.ignoreCause({ log: true })),
    );

  return ThreadHandoff.of({ options, propose, start, cancel, adopt, start_, settle });
});

export const layer = Layer.effect(ThreadHandoff, make);
