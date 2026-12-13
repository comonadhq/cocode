import { WORKSPACE_MISSING_ERROR_CODE, missingWorkspaceMessage } from "@cocode/contracts";
import { classifyCodexManagedError } from "../provider/CodexManagedErrors.ts";
import { modelSelectionsEqual } from "@cocode/shared/model";
import { projectComposerContextForProvider } from "@cocode/shared/composerContextReferences";
import { expandAssistantCitationsForProvider } from "@cocode/shared/assistantCitations";
import {
  CommandId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  findProviderHandoffAtRewindBoundary,
  latestProviderTurnForAttempt,
  type NodeId,
  withMessageSenderNote,
  type CheckpointId,
  type MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  getProviderAttachmentLimitError,
  isCompactionCommandMessage,
  isDeliveredProviderTurn,
  parseGoalCommand,
  RunId,
  RunAttemptId,
  ThreadId,
} from "@cocode/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as EffectAcpErrors from "effect-acp/errors";

import * as ServerConfig from "../config.ts";
import {
  CLAUDE_PROVIDER,
  CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
} from "./Adapters/ClaudeAdapterV2.ts";
import { withTurnStartReservation, withWorkspaceLease } from "../workspace/workspaceLease.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  makeRestoreMissingWorktree,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import type * as TaskFolders from "../workspace/TaskFolders.ts";
import * as EventSink from "./EventSink.ts";
import {
  backgroundCompactionApplyReason,
  backgroundCompactionMatches,
  providerThreadUsageByRun,
  type PreparedBackgroundCompaction,
} from "./BackgroundCompaction.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";

import * as ContextHandoffService from "./ContextHandoffService.ts";
import { canForkBusySourceNatively, isActiveRun } from "./CommandPolicy.ts";
import {
  attemptPromptDelivery,
  currentPromptDelivery,
  manualContinuationSource,
} from "@cocode/shared/orchestrationV2ManualContinuation";
import { contextBoundaryOrdinal, isScheduledFreshRun } from "./contextBoundary.ts";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffTokenCapConfig,
  handoffBudget,
  attachmentTokenAllowance,
  estimateTextTokens,
  contextUsageForHandoff,
  historicalMessage,
  latestNativeContextUsage,
  historyCost,
} from "@cocode/provider-core/server/handoffBudget";
import {
  deliverContextHandoffs,
  isSlashCommandMessage,
  withInlineContext,
} from "./ContextHandoffDelivery.ts";
import { isProviderCommand, outputInstructions } from "./runOutput.ts";
import * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import {
  ContextHandoffBackgroundWorkError,
  ContextHandoffBudgetError,
  knownProviderFailureMessage,
  makeProviderFailure,
} from "@cocode/provider-core/server/failure";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as SharedContext from "../sharedContext/SharedContext.ts";
import * as McpProviderSessions from "@cocode/provider-core/server/McpProviderSessions";
import { utf8ByteLength } from "../sharedContext/brief.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import {
  isRestartNoteContinuation,
  pendingRestartCancelledBackgroundWork,
  cohortWasStopped,
  pendingStoppedDelegatedTasks,
  previousTurnInterruptedOnFailure,
  SERVER_FAILURE_INTERRUPT_NOTE,
  restartCancelledBackgroundWorkNote,
  stoppedDelegatedTasksNote,
} from "./RestartBackgroundNote.ts";

export class ProviderTurnStartError extends Schema.TaggedError<ProviderTurnStartError>()(
  "ProviderTurnStartError",
  {
    runId: RunId,
    cause: Schema.optional(Schema.Defect()),
    phase: Schema.optional(Schema.Literals(["settlement", "execution"])),
  },
) {}

class WorktreeSetupScriptFailedError extends Schema.TaggedError<WorktreeSetupScriptFailedError>()(
  "WorktreeSetupScriptFailedError",
  { worktreePath: Schema.String, exitCode: Schema.NullOr(Schema.Number) },
) {
  override get message(): string {
    return `Setup script exited with ${this.exitCode ?? "no exit code"} in '${this.worktreePath}'.`;
  }
}

const isProviderTurnStartError = Schema.is(ProviderTurnStartError);
const isProviderAdapterProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);
const isProviderAdapterTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);
const isProviderAdapterOpenSessionError = Schema.is(
  ProviderAdapter.ProviderAdapterOpenSessionError,
);
const nonCompletingRunStatuses: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/**
 * The run whose ready end checkpoint is still the baseline before `run`: the last run, when every
 * run since is a queued message steered into it while it ran, after anything that message did.
 */
export const findBaselineSourceOrdinal = Effect.fn("findBaselineSourceOrdinal")(function* (
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: Pick<OrchestrationV2Run, "ordinal">,
  readPrompt: (messageId: MessageId) => Effect.Effect<OrchestrationV2TurnItem | null>,
  readCheckpoints: (
    id: CheckpointId,
  ) => Effect.Effect<Pick<OrchestrationV2ThreadProjection, "checkpoints">>,
) {
  const owners: Array<RunId | null> = [];
  // Runs come in ordinal order; a missing ordinal is a queued run that started late.
  let index = runs.findLastIndex((candidate) => candidate.ordinal < run.ordinal);
  for (let ordinal = run.ordinal - 1; runs[index]?.ordinal === ordinal; ordinal -= 1, index -= 1) {
    const previous = runs[index]!;
    const prompt =
      previous.status === "cancelled" && previous.checkpointId === null
        ? yield* readPrompt(previous.userMessageId)
        : null;
    if (prompt?.type === "user_message" && prompt.inputIntent === "promoted_queued_to_steer") {
      owners.push(prompt.runId);
      continue;
    }
    const [checkpoint] =
      owners.length > 0 &&
      owners.every((owner) => owner === previous.id) &&
      previous.checkpointId !== null &&
      ["completed", "interrupted", "cancelled"].includes(previous.status)
        ? (yield* readCheckpoints(previous.checkpointId)).checkpoints
        : [];
    return checkpoint?.status === "ready" &&
      checkpoint.runId === previous.id &&
      checkpoint.appRunOrdinal === ordinal
      ? ordinal
      : undefined;
  }
  return undefined;
});

function nextProviderTurnOrdinal(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
  attemptId: OrchestrationV2RunAttempt["id"],
) {
  const turns = projection.providerTurns.filter(
    (turn) => turn.providerThreadId === providerThreadId,
  );
  const storedAttemptIds = new Set(turns.map((turn) => turn.runAttemptId));
  const runOrdinals = new Map(projection.runs.map((run) => [run.id, run.ordinal]));
  const ordinalOf = (attempt: OrchestrationV2RunAttempt) => runOrdinals.get(attempt.runId) ?? 0;
  const started = projection.attempts
    .filter(
      (attempt) =>
        attempt.providerThreadId === providerThreadId &&
        attempt.id !== attemptId &&
        attempt.startedAt !== null,
    )
    .toSorted((a, b) => ordinalOf(a) - ordinalOf(b) || a.attemptOrdinal - b.attemptOrdinal);
  const lastStored = started.findLastIndex((attempt) => storedAttemptIds.has(attempt.id));
  const pendingTurns = started.length - 1 - lastStored;
  return turns.reduce((max, turn) => Math.max(max, turn.ordinal), 0) + pendingTurns + 1;
}

const CUT_TURN_SETTLED = "cut-turn-settled";

/**
 * The previous run's cancelled or interrupted turn when no adapter said whether it kept the
 * request. A Stop settles a cancelled turn as it ends; a restart cancels the turn with no adapter
 * left to tell, and an interrupted turn the adapter only remembered in memory is lost with its session.
 */
function unsettledStoppedProviderTurn(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
  run: Pick<OrchestrationV2Run, "ordinal">,
  providerThread: Pick<OrchestrationV2ProviderThread, "id" | "nativeThreadRef">,
) {
  const previous = projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, candidate) =>
      candidate.ordinal < run.ordinal &&
      candidate.providerThreadId === providerThread.id &&
      candidate.startedAt !== null &&
      (latest === undefined || candidate.ordinal > latest.ordinal)
        ? candidate
        : latest,
    undefined,
  );
  if (
    (previous?.status !== "cancelled" && previous?.status !== "interrupted") ||
    previous.activeAttemptId === null
  )
    return undefined;
  const turn = projection.providerTurns.findLast(
    (candidate) =>
      candidate.runAttemptId === previous.activeAttemptId &&
      candidate.providerThreadId === providerThread.id,
  );
  const nativeTurnId = turn?.nativeTurnRef?.nativeId;
  if (
    turn === undefined ||
    nativeTurnId == null ||
    (turn.status !== "cancelled" && turn.status !== "interrupted") ||
    turn.promptDropped === true ||
    (turn.nativeThreadRef !== undefined &&
      turn.nativeThreadRef.nativeId !== providerThread.nativeThreadRef?.nativeId)
  )
    return undefined;
  return { run: previous, turn, nativeTurnId };
}
const PROMPT_REFUSAL_TAGS = [
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  "ClaudeAppendSystemPromptFileError",
  "ClaudeAppendSystemPromptMissingValueError",
  "ClaudeSettingsLaunchArgError",
  "ClaudeMcpRegistrationTimeoutError",
  "ClaudeConversationNotFoundError",
] as const;

const refusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (isProviderAdapterTurnStartError(error) && error.refusedBeforePrompt === true) ||
  (isProviderAdapterProtocolError(error) &&
    error.driver === CLAUDE_PROVIDER &&
    error.detail === CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL) ||
  (Predicate.hasProperty(error, "cause") && refusedBeforePrompt(error.cause));

// The provider may have acted on a request it never answered, so a retry could duplicate it.
const OUTCOME_UNKNOWN_TAGS = ["CodexAppServerUnresponsiveError"] as const;

const outcomeUnknown = (error: unknown): boolean =>
  OUTCOME_UNKNOWN_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (Predicate.hasProperty(error, "cause") && outcomeUnknown(error.cause));

// An ACP agent that restarted under a loaded thread reloads its session when the turn starts, before
// any prompt. A failed reload is a failed resume that surfaced after the run began.
const NATIVE_SESSION_LOAD_METHODS: ReadonlySet<unknown> = new Set([
  "session/load",
  "session/resume",
]);

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const nativeSessionLoadFailed = (error: unknown): boolean =>
  (isAcpRequestError(error) && NATIVE_SESSION_LOAD_METHODS.has(error.method)) ||
  (Predicate.hasProperty(error, "cause") && nativeSessionLoadFailed(error.cause));

/**
 * Whether a non-truncating provider's native session lost the conversation kept before `run`.
 * Rollback resets it: the newest accepted turn was rolled back (works without legacy-missing
 * native ids) or ran under another native id (rollback of runs the provider never accepted).
 */
function nativeSessionMissesKeptTurns(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "attempts" | "providerTurns" | "contextHandoffs"
  >,
  providerThread: OrchestrationV2ProviderThread,
  run: OrchestrationV2Run,
): boolean {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return false;
  if (
    projection.contextHandoffs.some(
      (handoff) =>
        handoff.toProviderThreadId === providerThread.id &&
        handoff.delivery?.nativeThreadId === nativeId &&
        handoff.delivery.status !== "pending",
    )
  ) {
    return false;
  }
  const accepted = new Set(
    projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const runs = new Map(projection.runs.map((source) => [source.id, source]));
  let newest:
    | { readonly run: OrchestrationV2Run; readonly attempt: OrchestrationV2RunAttempt }
    | undefined;
  let keepsHistory =
    projection.thread.forkedFrom?.type === "run" && projection.thread.lineage.sideChat !== true;
  for (const attempt of projection.attempts) {
    const source = runs.get(attempt.runId);
    if (!accepted.has(attempt.id) || source === undefined || source.ordinal >= run.ordinal)
      continue;
    if (source.status !== "rolled_back") keepsHistory = true;
    if (
      attempt.providerThreadId === providerThread.id &&
      (newest === undefined ||
        source.ordinal > newest.run.ordinal ||
        (source.ordinal === newest.run.ordinal &&
          attempt.attemptOrdinal > newest.attempt.attemptOrdinal))
    ) {
      newest = { run: source, attempt };
    }
  }
  return (
    keepsHistory &&
    newest !== undefined &&
    (newest.run.status === "rolled_back" ||
      (newest.attempt.nativeThreadId !== undefined && newest.attempt.nativeThreadId !== nativeId))
  );
}

const startFailureMessage = (error: Error): string => {
  const nestedCause = "cause" in error ? error.cause : undefined;
  return (
    knownProviderFailureMessage(error) ??
    (nestedCause instanceof Error
      ? nestedCause.message
      : typeof nestedCause === "string"
        ? nestedCause
        : error.message)
  );
};

export interface ProviderTurnStartServiceV2Shape {
  readonly start: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly targetAttemptId?: RunAttemptId;
    readonly willRetry?: boolean;
  }) => Effect.Effect<void, ProviderTurnStartError>;
  readonly failStartingRun: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly targetAttemptId: RunAttemptId;
    readonly message?: string;
  }) => Effect.Effect<void, ProviderTurnStartError>;
}

export class ProviderTurnStartServiceV2 extends Context.Service<
  ProviderTurnStartServiceV2,
  ProviderTurnStartServiceV2Shape
>()("cocode/orchestration-v2/ProviderTurnStartService/ProviderTurnStartServiceV2") {}

export const layer: Layer.Layer<
  ProviderTurnStartServiceV2,
  never,
  | BackgroundCompactionService.BackgroundCompactions
  | EventSink.EventSinkV2
  | ContextHandoffService.ContextHandoffServiceV2
  | IdAllocator.IdAllocatorV2
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectService.ProjectService
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | ProviderAuthService.ProviderAuthService
  | ProjectionStore.ProjectionStoreV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunExecutionService.RunExecutionServiceV2
  | RuntimePolicy.RuntimePolicyV2
  | TurnItemPositionStore.TurnItemPositionStoreV2
  | TaskFolders.TaskFolders
  | ThreadWorktreeRestore
> = Layer.effect(
  ProviderTurnStartServiceV2,
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const contextHandoffService = yield* ContextHandoffService.ContextHandoffServiceV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projects = yield* ProjectService.ProjectService;
    const setupScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
    const providerAuth = yield* ProviderAuthService.ProviderAuthService;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
    const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
    const sharedContext = yield* Effect.serviceOption(SharedContext.SharedContext);
    const mcpSessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
    const restoreMissingWorktree = yield* makeRestoreMissingWorktree;
    const worktreeRestore = yield* ThreadWorktreeRestore;
    const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const backgroundCompactions = yield* BackgroundCompactionService.BackgroundCompactions;
    const serverSettings = yield* ServerSettings.ServerSettingsService;

    const readLatestProviderTurnOrdinal: NonNullable<
      ProviderAdapter.ProviderAdapterV2TurnInput["readLatestProviderTurnOrdinal"]
    > = (turn) =>
      projectionStore
        .getThreadRecords(turn.threadId, ["providerTurns"], {
          providerTurnThreadIds: [turn.providerThreadId],
        })
        .pipe(
          Effect.map(({ providerTurns }) =>
            providerTurns.reduce((latest, stored) => Math.max(latest, stored.ordinal), 0),
          ),
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(0) }),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                driver: turn.driver,
                providerThreadId: turn.providerThreadId,
                cause,
              }),
          ),
        );

    // Build draining callbacks outside startup scope so they cannot retain full thread history.
    const makeRunControls = (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly attemptId: OrchestrationV2RunAttempt["id"];
      readonly providerThreadId: OrchestrationV2ProviderThread["id"];
      readonly runOrdinal: number;
      readonly worktreePath: string | null;
      readonly inheritedBackgroundTurnItems: ReturnType<
        typeof RunExecutionService.selectInheritedBackgroundTurnItems
      >;
    }) => {
      const isCurrentAttemptIn = (statuses: ReadonlyArray<OrchestrationV2Run["status"]>) =>
        projectionStore
          .getRun(input.threadId, input.runId)
          .pipe(
            Effect.map(
              (run) => run?.activeAttemptId === input.attemptId && statuses.includes(run.status),
            ),
          );
      const isCurrentAttemptInStatus = (expectedStatus: OrchestrationV2Run["status"]) =>
        isCurrentAttemptIn([expectedStatus]);
      return {
        isCurrentAttemptInStatus,
        loadInheritedBackgroundTurnItems: () =>
          projectionStore
            .getInheritedBackgroundTurnItems({
              threadId: input.threadId,
              currentProviderThreadId: input.providerThreadId,
              currentRunOrdinal: input.runOrdinal,
            })
            .pipe(Effect.catchCause(() => Effect.succeed(input.inheritedBackgroundTurnItems))),
        readLatestProviderTurnOrdinal,
        shouldStartProviderTurn: () => isCurrentAttemptInStatus("running"),
        shouldFinalizeRun: () => isCurrentAttemptIn(["starting", "running"]),
        hasUnpairedRunInterruptRequest: () =>
          projectionStore
            .hasUnpairedRunInterruptRequest(
              input.threadId,
              idAllocator.derive.runSignalTurnItem({
                runId: input.runId,
                signal: "interrupt-request",
              }),
              idAllocator.derive.runSignalTurnItem({
                runId: input.runId,
                signal: "interrupt-result",
              }),
            )
            .pipe(Effect.catchCause(() => Effect.succeed(false))),
        hasWorkspaceMoved: () =>
          projectionStore.getThread(input.threadId).pipe(
            Effect.map((current) => current.worktreePath !== input.worktreePath),
            Effect.catchCause(() => Effect.succeed(false)),
          ),
        loadUnsettledWork: (threadId: ThreadId, nodeIds: ReadonlyArray<NodeId>) =>
          projectionStore
            .getThreadRecords(threadId, ["subagents", "nodes", "turnItems"], {
              nodeIds,
              subagentIds: nodeIds,
              turnItemStatuses: ["pending", "running", "waiting"],
            })
            .pipe(
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () =>
                  Effect.succeed({ subagents: [], nodes: [], turnItems: [] }),
              }),
            ),
        loadRunInterruptReason: () =>
          projectionStore
            .getThreadRecords(input.threadId, ["turnItems"], {
              turnItemTypes: ["run_interrupt_request"],
              turnItemRunIds: [input.runId],
            })
            .pipe(
              Effect.map(({ turnItems }) => {
                const request = turnItems.find((item) => item.type === "run_interrupt_request");
                return request?.type === "run_interrupt_request" ? request.message : undefined;
              }),
              Effect.catchCause(() => Effect.undefined),
            ),
      };
    };

    const makeDeliverySession = (
      session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
      startWithHandoffs: (
        input: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
        compact?: boolean,
      ) => ReturnType<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>,
    ) => {
      let deliver: typeof startWithHandoffs | undefined = startWithHandoffs;
      const start = (
        input: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
        compact = false,
      ) =>
        Effect.suspend(() => {
          if (deliver !== undefined) return deliver(input, compact);
          if (input.resume === true && session.resumeTurn !== undefined) {
            const { message, resume: _resume, ...rest } = input;
            return session.resumeTurn({ ...rest, messageId: message.messageId });
          }
          return compact && session.compactThread !== undefined
            ? session.compactThread(input)
            : session.startTurn(input);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              deliver = undefined;
            }),
          ),
        );
      return {
        ...session,
        startTurn: (input: Parameters<typeof session.startTurn>[0]) => start(input),
        // Pending context can prompt a resume, so even a session without native resume takes one.
        resumeTurn: (input: ProviderAdapter.ProviderAdapterV2ResumeTurnInput) =>
          session.resumeTurn === undefined && deliver === undefined
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: session.driver,
                  threadId: input.threadId,
                  providerThreadId: input.providerThread.id,
                  runId: input.runId,
                  cause: new ProviderAdapter.ProviderResumeUnsupportedError({
                    driver: session.driver,
                    providerThreadId: input.providerThread.id,
                  }),
                }),
              )
            : start(ProviderAdapter.resumeTurnInput(input)),
        ...(session.compactThread === undefined
          ? {}
          : {
              compactThread: (input: Parameters<typeof session.startTurn>[0]) => start(input, true),
            }),
      };
    };

    const writeBeforeStart = Effect.fn("orchestrationV2.providerTurnStart.settleBeforeStart")(
      function* (input: {
        readonly run: OrchestrationV2Run;
        readonly attemptId: RunAttemptId;
        readonly rootNode: OrchestrationV2ExecutionNode | undefined;
        readonly attempt: OrchestrationV2RunAttempt | undefined;
        readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly signal: string;
        readonly status: "completed" | "failed" | "starting";
        readonly now: DateTime.Utc;
        readonly startedAt?: DateTime.Utc;
        readonly providerInstanceId: OrchestrationV2Run["providerInstanceId"];
        readonly itemProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
        readonly item:
          | Pick<Extract<OrchestrationV2TurnItem, { type: "error" }>, "type" | "title" | "failure">
          | Pick<
              Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
              "type" | "title" | "driver" | "summary"
            >
          | Pick<
              Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
              "type" | "title" | "input" | "output" | "exitCode"
            >;
        readonly providerThreadUpdate?: OrchestrationV2ProviderThread;
        readonly beforeWrite?: Effect.Effect<boolean>;
        readonly additionalEvents?: ReadonlyArray<OrchestrationV2DomainEvent>;
      }) {
        const { run, rootNode, attempt, turnItems, now, status } = input;
        const runId = run.id;
        const started = input.startedAt === undefined ? {} : { startedAt: input.startedAt };
        const item: OrchestrationV2TurnItem = {
          id: idAllocator.derive.runSignalTurnItem({ runId, signal: input.signal }),
          threadId: run.threadId,
          runId,
          nodeId: run.rootNodeId,
          providerThreadId: input.itemProviderThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal:
            turnItems.reduce(
              (maximum, item) => (item.runId === runId ? Math.max(maximum, item.ordinal) : maximum),
              0,
            ) + 1,
          status: status === "starting" ? "completed" : status,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...input.item,
        };
        const eventPayloads = [
          { type: "turn-item.updated", payload: item },
          ...(status === "starting"
            ? []
            : [
                {
                  type: "run.updated" as const,
                  payload: { ...run, status, ...started, completedAt: now },
                },
                ...(attempt === undefined
                  ? []
                  : [
                      {
                        type: "run-attempt.updated" as const,
                        payload: { ...attempt, status, ...started, completedAt: now },
                      },
                    ]),
                ...(rootNode === undefined
                  ? []
                  : [
                      {
                        type: "node.updated" as const,
                        payload: { ...rootNode, status, ...started, completedAt: now },
                      },
                    ]),
              ]),
          ...(input.providerThreadUpdate === undefined
            ? []
            : [
                {
                  type: "provider-thread.updated" as const,
                  payload: input.providerThreadUpdate,
                },
              ]),
        ] as const;
        const events = yield* Effect.forEach(eventPayloads, (event) =>
          Effect.gen(function* () {
            return {
              ...event,
              id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
              threadId: run.threadId,
              runId,
              ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
              providerInstanceId: input.providerInstanceId,
              occurredAt: now,
            } satisfies OrchestrationV2DomainEvent;
          }),
        );
        if (input.beforeWrite !== undefined && !(yield* input.beforeWrite))
          return "unused" as const;
        const written = yield* eventSink.writeIfRunCurrent({
          threadId: run.threadId,
          runId,
          activeAttemptId: input.attemptId,
          expectedStatus: "starting",
          events: [...events, ...(input.additionalEvents ?? [])],
        });
        if (!written.committed) return "stopped" as const;
        return status === "starting" ? ("switched" as const) : ("settled" as const);
      },
    );

    const applyPreparedCompaction = Effect.fn(
      "orchestrationV2.providerTurnStart.applyPreparedCompaction",
    )(function* (input: {
      readonly compaction: PreparedBackgroundCompaction;
      readonly sameSession: boolean;
      readonly applyPreparedCompaction: NonNullable<
        ProviderAdapter.ProviderAdapterV2SessionRuntime["applyPreparedCompaction"]
      >;
      readonly discard: ProviderAdapter.ProviderAdapterV2SessionRuntime["discardPreparedCompaction"];
      readonly sessionThreshold: number | undefined;
      readonly message: "compaction" | "other_slash" | "normal";
      readonly run: OrchestrationV2Run;
      readonly rootNode: OrchestrationV2ExecutionNode;
      readonly attempt: OrchestrationV2RunAttempt;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly projection: Pick<
        OrchestrationV2ThreadProjection,
        "runs" | "attempts" | "providerTurns" | "turnItems" | "contextHandoffs"
      >;
      readonly driver: OrchestrationV2ProviderThread["driver"];
    }) {
      const { compaction, run, rootNode, attempt, providerThread } = input;
      const logContext = {
        threadId: run.threadId,
        runId: run.id,
        providerThreadId: providerThread.id,
      };
      const enabled = serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.backgroundCompactionEnabled),
        Effect.orElseSucceed(() => false),
      );
      const sourceNativeId = providerThread.nativeThreadRef?.nativeId;
      if (
        input.projection.contextHandoffs.some(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.status === "pending" &&
            handoff.delivery.nativeThreadId === sourceNativeId,
        )
      ) {
        return "unused" as const;
      }
      const matches =
        input.sameSession &&
        backgroundCompactionMatches(compaction, { providerThread, run }) &&
        (yield* enabled);
      const compactions = matches
        ? yield* projectionStore
            .getThreadRecords(run.threadId, ["turnItems"], {
              turnItemTypes: ["compaction"],
              turnItemStatuses: ["completed"],
            })
            .pipe(
              Effect.map((records) => records.turnItems),
              Effect.orElseSucceed(() => undefined),
            )
        : [];
      const reason =
        matches && compactions !== undefined
          ? backgroundCompactionApplyReason({
              compaction,
              message: input.message,
              usageByRun: providerThreadUsageByRun(
                { ...input.projection, turnItems: compactions },
                providerThread.id,
                run.ordinal,
              ),
              sessionThreshold: input.sessionThreshold,
            })
          : null;
      if (reason === null && matches && input.message !== "compaction") return "unused" as const;
      let committed = false;
      const applyTaken = Effect.gen(function* () {
        if (reason === null || reason === "does_not_fit") return "unused" as const;
        const applied = yield* input
          .applyPreparedCompaction({
            providerThread,
            prepared: compaction.prepared,
            modelSelection: compaction.modelSelection,
          })
          .pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("background compaction could not be applied", {
                  ...logContext,
                  cause,
                }).pipe(Effect.as(null)),
            ),
          );
        if (applied?.nativeThreadRef?.nativeId == null) return "unused" as const;
        const now = yield* DateTime.now;
        const switched: OrchestrationV2ProviderThread = {
          ...applied,
          contextUsage: null,
          updatedAt: now,
        };
        const item = {
          type: "compaction" as const,
          title: "Context compacted",
          driver: input.driver,
        };
        const signal = "background-compaction";
        const copyNativeThreadId = applied.nativeThreadRef.nativeId;
        const carriedHandoffs = yield* Effect.forEach(
          input.projection.contextHandoffs.flatMap((handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery !== undefined &&
            handoff.delivery.status !== "pending" &&
            handoff.delivery.nativeThreadId === sourceNativeId
              ? [{ ...handoff, delivery: handoff.delivery }]
              : [],
          ),
          (handoff) =>
            Effect.gen(function* () {
              return {
                id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
                type: "context-handoff.updated" as const,
                threadId: run.threadId,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...handoff,
                  delivery: { ...handoff.delivery, nativeThreadId: copyNativeThreadId },
                  updatedAt: now,
                },
              } satisfies OrchestrationV2DomainEvent;
            }),
        );
        const command = reason === "compaction_command";
        return yield* writeBeforeStart({
          run,
          attemptId: attempt.id,
          rootNode,
          attempt,
          turnItems: input.projection.turnItems,
          signal,
          status: command ? "completed" : "starting",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item,
          providerThreadUpdate: command ? { ...switched, status: "idle" } : switched,
          beforeWrite: enabled.pipe(
            Effect.flatMap((on) =>
              on ? backgroundCompactions.release(compaction) : Effect.succeed(false),
            ),
          ),
          additionalEvents: carriedHandoffs,
        }).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              committed = outcome === "switched" || outcome === "settled";
            }),
          ),
          Effect.tap(() =>
            committed && Option.isSome(sharedContext)
              ? sharedContext.value
                  .recordDelivery({ kind: "provider-reset", threadId: run.threadId })
                  .pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning(
                        "Failed to record shared context reset after compaction",
                        logContext,
                      ),
                    ),
                  )
              : Effect.void,
          ),
          Effect.uninterruptible,
          Effect.tap((outcome) =>
            Effect.logInfo("background compaction apply", { ...logContext, reason, outcome }),
          ),
        );
      });
      return yield* Effect.acquireUseRelease(
        backgroundCompactions.take(compaction),
        (taken) => (taken ? applyTaken : Effect.succeed("unused" as const)),
        (taken) =>
          !taken || committed
            ? Effect.void
            : backgroundCompactions
                .release(compaction)
                .pipe(Effect.andThen(input.discard?.(compaction.prepared) ?? Effect.void)),
      );
    });

    const failStartingRun = Effect.fn("ProviderTurnStartService.failStartingRun")(
      function* ({
        threadId,
        runId,
        targetAttemptId,
        message,
      }: {
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly targetAttemptId: RunAttemptId;
        readonly message?: string;
      }) {
        const run = yield* projectionStore.getRun(threadId, runId);
        if (run?.status !== "starting" || run.activeAttemptId !== targetAttemptId) return;
        const projection = yield* projectionStore.getThreadRecords(
          threadId,
          ["nodes", "attempts", "turnItems"],
          {
            nodeIds: run.rootNodeId === null ? [] : [run.rootNodeId],
            turnItemRunId: runId,
          },
        );
        yield* writeBeforeStart({
          run,
          attemptId: targetAttemptId,
          rootNode: projection.nodes.find((candidate) => candidate.id === run.rootNodeId),
          attempt: projection.attempts.find((candidate) => candidate.id === targetAttemptId),
          turnItems: projection.turnItems,
          signal: "provider-turn-start-failure",
          status: "failed",
          now: yield* DateTime.now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: run.providerThreadId,
          item: {
            type: "error",
            title: "Turn failed to start",
            failure: makeProviderFailure({
              message:
                message ?? "CoCode could not start this turn. Send the message again to retry.",
            }),
          },
        });
      },
      (effect, { runId }) =>
        effect.pipe(
          Effect.mapError(
            (cause) => new ProviderTurnStartError({ runId, phase: "settlement", cause }),
          ),
        ),
    );

    const start = Effect.fn("orchestrationV2.providerTurnStart.start")(function* (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly targetAttemptId?: RunAttemptId;
      readonly willRetry?: boolean;
    }) {
      const { runId, threadId } = input;
      const projection = yield* projectionStore.getTurnStartContext(input.threadId, runId);
      const run = projection.runs.find((candidate) => candidate.id === runId);
      if (run === undefined) {
        return yield* new ProviderTurnStartError({ runId, cause: `Run ${runId} was not found.` });
      }
      if (
        projection.thread.deletedAt != null ||
        run.status !== "starting" ||
        (input.targetAttemptId !== undefined && run.activeAttemptId !== input.targetAttemptId)
      ) {
        return;
      }
      const rootNode = projection.nodes.find((candidate) => candidate.id === run.rootNodeId);
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === run.providerThreadId,
      );
      const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
      const checkpointScope = projection.checkpointScopes.find(
        (candidate) => candidate.id === rootNode?.checkpointScopeId,
      );
      // Older versions also stored subagent replies as history handoffs. Their
      // queued completion messages carry the results without a history budget.
      const subagentResultTransfers = new Set(
        projection.contextTransfers
          .filter((transfer) => transfer.type === "subagent_result")
          .map((transfer) => transfer.id),
      );
      const contextBoundary = contextBoundaryOrdinal(projection);
      const deliveredAttemptIds = new Set(
        projection.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
      );
      const slashCommandMessageIds = new Set(
        projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
      );
      const keptAcceptedRunsAfter = (ordinal: number) => {
        const deliveredRunIds = new Set(
          projection.attempts
            .filter((attempt) => deliveredAttemptIds.has(attempt.id))
            .map((attempt) => attempt.runId),
        );
        return projection.runs.filter(
          (source) =>
            source.providerThreadId === run.providerThreadId &&
            source.ordinal > ordinal &&
            source.ordinal < run.ordinal &&
            source.status !== "rolled_back" &&
            (source.status === "completed" || deliveredRunIds.has(source.id)),
        );
      };
      const firstDestination = providerThread?.firstRunOrdinal;
      const firstHandoff =
        run.freshContext !== true &&
        firstDestination != null &&
        firstDestination > Math.max(1, contextBoundary) &&
        providerThread !== undefined &&
        projection.contextHandoffs.length > 0
          ? findProviderHandoffAtRewindBoundary(
              providerThread,
              projection.runs.find((source) => source.ordinal === firstDestination - 1),
              projection.contextHandoffs,
            )
          : undefined;
      const isRewoundBoundaryHandoff =
        firstHandoff !== undefined &&
        (firstHandoff.delivery === undefined || firstHandoff.delivery.status === "pending") &&
        projection.runs.some(
          (source) => source.id === firstHandoff.targetRunId && source.status === "rolled_back",
        );
      const keptAcceptedAfterFirstHandoff = isRewoundBoundaryHandoff
        ? keptAcceptedRunsAfter(firstHandoff.coveredRunOrdinals.to)
        : [];
      const rewoundHandoff =
        isRewoundBoundaryHandoff && keptAcceptedAfterFirstHandoff.length === 0
          ? firstHandoff
          : undefined;
      const deferredRewoundHandoff =
        isRewoundBoundaryHandoff &&
        firstHandoff.delivery === undefined &&
        keptAcceptedAfterFirstHandoff.every((source) =>
          slashCommandMessageIds.has(source.userMessageId),
        )
          ? firstHandoff
          : undefined;
      const isPendingForRun = (handoff: OrchestrationV2ContextHandoff, anyProviderThread = false) =>
        handoff.status === "ready" &&
        (handoff.targetRunId === run.id ||
          handoff === rewoundHandoff ||
          handoff === deferredRewoundHandoff ||
          ((anyProviderThread || handoff.toProviderThreadId === run.providerThreadId) &&
            projection.runs.some(
              (source) =>
                source.id === handoff.targetRunId &&
                // A settled delivery retires history of this thread: the session that took it
                // holds it, and a fresh session starts from a full summary of the thread. That
                // summary lacks another thread's history (a fork source, a merge-back).
                (((source.status === "failed" ||
                  source.status === "interrupted" ||
                  source.status === "cancelled") &&
                  !(
                    (handoff.delivery?.status === "injected" ||
                      handoff.delivery?.status === "inline") &&
                    handoff.fromProviderThreadIds.length > 0 &&
                    handoff.fromProviderThreadIds.every((id) =>
                      projection.providerThreads.some((candidate) => candidate.id === id),
                    )
                  )) ||
                  (source.status === "completed" &&
                    handoff.delivery === undefined &&
                    // Slash command turns defer history to the next turn.
                    slashCommandMessageIds.has(source.userMessageId))),
            )));
      const isSideChatHandoff = (handoff: OrchestrationV2ContextHandoff) =>
        projection.thread.lineage.sideChat === true &&
        ContextHandoffService.isSideChatContextHandoff(handoff);
      const handoffs = projection.contextHandoffs.filter(
        (handoff) =>
          !isSideChatHandoff(handoff) &&
          (handoff.transferId == null || !subagentResultTransfers.has(handoff.transferId)) &&
          isPendingForRun(handoff),
      );
      // Carried forward until a provider turn accepts them, also after a provider switch. A fresh
      // session starts without them, and an unscheduled fresh run retires them. A schedule's fresh
      // run is a side conversation, so the thread's next turn still gets them.
      const carriedSideChatHandoffs = projection.contextHandoffs.filter(
        (handoff) =>
          isSideChatHandoff(handoff) &&
          handoff.delivery === undefined &&
          isPendingForRun(handoff, true),
      );
      const sideChatHandoff = run.freshContext === true ? undefined : carriedSideChatHandoffs[0];
      const nativeForkTransfer = projection.contextTransfers.find(
        (transfer) =>
          transfer.type === "fork" &&
          transfer.targetThreadId === input.threadId &&
          transfer.targetRunId === run.id &&
          transfer.status === "pending" &&
          transfer.resolution === null,
      );
      if (
        rootNode === undefined ||
        attempt === undefined ||
        providerThread === undefined ||
        providerThread.providerSessionId === null ||
        message === undefined ||
        checkpointScope === undefined
      ) {
        return yield* new ProviderTurnStartError({
          runId,
          cause: `Run ${runId} is missing its execution projection state.`,
        });
      }
      const settlementState = {
        run,
        rootNode,
        attempt,
        attemptId: attempt.id,
        turnItems: projection.turnItems,
      };
      if (
        carriedSideChatHandoffs.length > 0 &&
        run.freshContext === true &&
        !isScheduledFreshRun(run, projection.turnItems)
      ) {
        const updatedAt = yield* DateTime.now;
        const retired = yield* eventSink.writeIfRunCurrent({
          threadId: run.threadId,
          runId,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: yield* Effect.forEach(carriedSideChatHandoffs, (handoff) =>
            Effect.map(idAllocator.allocate.event({ threadId: projection.thread.id }), (id) => ({
              id,
              type: "context-handoff.updated" as const,
              threadId: projection.thread.id,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: updatedAt,
              payload: { ...handoff, status: "superseded" as const, updatedAt },
            })),
          ),
        });
        if (!retired.committed) return;
      }
      const manualResume =
        run.manualContinuationOfRunId !== undefined && attempt.reason !== "steering_restart";
      const continuation = manualResume ? manualContinuationSource(run, projection) : undefined;
      const unsentMessage =
        continuation?.kind === "unsent"
          ? projection.messages.find((candidate) => candidate.id === continuation.run.userMessageId)
          : undefined;
      const providerMessage = unsentMessage ?? message;
      const resumeNative = manualResume && continuation?.kind !== "unsent";
      const resumeUnknown = continuation?.kind === "unknown";
      const settleStartFailure = Effect.fn("ProviderTurnStartService.settleStartFailure")(
        function* (failed: {
          readonly signal: string;
          readonly title: string;
          readonly error: Error;
          readonly message?: string;
          readonly code?: string;
        }) {
          yield* writeBeforeStart({
            ...settlementState,
            signal: failed.signal,
            status: "failed",
            now: yield* DateTime.now,
            providerInstanceId: run.providerInstanceId,
            itemProviderThreadId: providerThread.id,
            item: {
              type: "error",
              title: failed.title,
              failure: makeProviderFailure({
                cause: failed.error,
                message: failed.message ?? startFailureMessage(failed.error),
                class: "provider_error",
                code: failed.code,
              }),
            },
          });
        },
      );
      if (continuation?.kind === "unsent" && unsentMessage === undefined) {
        return yield* new ProviderTurnStartError({
          runId,
          cause: "The stopped run's unsent message is missing.",
        });
      }
      if (
        expandAssistantCitationsForProvider(providerMessage.text).length >
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS
      ) {
        yield* writeBeforeStart({
          ...settlementState,
          signal: "expanded-input-too-long",
          status: "failed",
          now: yield* DateTime.now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "error",
            title: "Message is too long",
            failure: makeProviderFailure({
              class: "validation_error",
              message: `Message exceeds ${PROVIDER_SEND_TURN_MAX_INPUT_CHARS.toLocaleString("en-US")} characters after expanding quotes. Shorten it and try again.`,
            }),
          },
        });
        return;
      }
      if (
        providerMessage.attachments.length === 0 &&
        providerMessage.text.trimStart().startsWith("/")
      ) {
        const isEmptyCompaction =
          providerMessage.text.trim().toLowerCase() === "/compact" && !projection.hasConversation;
        // Preparation may select a new provider; account commands still target the last native session.
        const nativeThreads = new Map(
          projection.providerThreads
            .filter(
              (candidate) => candidate.ownerNodeId === null && candidate.nativeThreadRef !== null,
            )
            .map((candidate) => [candidate.id, candidate]),
        );
        const previousNativeRun = projection.runs.reduce<OrchestrationV2Run | undefined>(
          (previous, candidate) =>
            candidate.ordinal < run.ordinal &&
            candidate.providerThreadId !== null &&
            nativeThreads.has(candidate.providerThreadId) &&
            (previous === undefined || candidate.ordinal > previous.ordinal)
              ? candidate
              : previous,
          undefined,
        );
        const nativeThread = nativeThreads.get(
          previousNativeRun?.providerThreadId ??
            projection.thread.activeProviderThreadId ??
            providerThread.id,
        );
        const authInstanceId = nativeThread?.providerInstanceId ?? run.providerInstanceId;
        const authResult = isEmptyCompaction
          ? null
          : yield* Effect.result(
              providerAuth.tryHandlePromptCommand({
                instanceId: authInstanceId,
                text: projectComposerContextForProvider({
                  text: providerMessage.text,
                  records: providerMessage.context?.records ?? [],
                }),
                hasAttachments: false,
                // A scheduled delivery keeps its task author's createdBy.
                sentByPerson:
                  providerMessage.createdBy === "user" &&
                  providerMessage.scheduledTaskId === undefined,
              }),
            );
        if (isEmptyCompaction || authResult?._tag === "Failure" || authResult?.success) {
          const now = yield* DateTime.now;
          const failure = isEmptyCompaction
            ? makeProviderFailure({
                class: "validation_error",
                message: "Start a conversation before compacting this thread.",
              })
            : authResult?._tag === "Failure"
              ? makeProviderFailure({
                  class: "permission_error",
                  message: authResult.failure.detail,
                })
              : undefined;
          const status = failure === undefined ? "completed" : "failed";
          yield* writeBeforeStart({
            ...settlementState,
            signal: isEmptyCompaction ? "empty-compaction" : "provider-sign-out",
            status,
            now,
            startedAt: now,
            providerInstanceId: authInstanceId,
            itemProviderThreadId: nativeThread?.id ?? providerThread.id,
            item:
              failure !== undefined
                ? {
                    type: "error",
                    title: isEmptyCompaction
                      ? "Cannot compact an empty thread"
                      : "Provider sign-out failed",
                    failure,
                  }
                : {
                    type: "command_execution",
                    title: "Provider signed out",
                    input: providerMessage.text.trim(),
                    output: "Provider signed out",
                    exitCode: 0,
                  },
            providerThreadUpdate: {
              ...providerThread,
              status:
                providerThread.status === "error"
                  ? "error"
                  : providerThread.nativeThreadRef === null
                    ? "not_loaded"
                    : "idle",
              updatedAt: now,
            },
          });
          return;
        }
      }
      const recreateResult = yield* Effect.result(restoreMissingWorktree(projection.thread));
      if (recreateResult._tag === "Failure") {
        if (input.willRetry === true) return yield* recreateResult.failure;
        const { worktreePath } = projection.thread;
        const stillMissing =
          worktreePath !== null &&
          !(yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => true)));
        yield* settleStartFailure({
          signal: "worktree-recreate-failure",
          title: "Couldn't recreate thread workspace",
          error: recreateResult.failure,
          ...(stillMissing
            ? { code: WORKSPACE_MISSING_ERROR_CODE, message: missingWorkspaceMessage(worktreePath) }
            : { message: recreateResult.failure.message }),
        });
        return;
      }
      const recreatedBeforeDispatch = yield* worktreeRestore.takeRecreated(projection.thread.id);
      const recreated =
        recreateResult.success ??
        (recreatedBeforeDispatch?.worktreePath === projection.thread.worktreePath
          ? recreatedBeforeDispatch
          : undefined);
      if (recreated !== undefined) {
        const { project, worktreePath } = recreated;
        // Opening the setup terminal takes its own workspace lease.
        return {
          worktreeSetup: Effect.gen(function* () {
            const setupResult = yield* Effect.result(
              Effect.gen(function* () {
                const setup = yield* setupScripts.runForThread({
                  threadId: projection.thread.id,
                  projectId: project.id,
                  projectCwd: project.workspaceRoot,
                  worktreePath,
                  project,
                  observeCompletion: {},
                });
                if (setup.status !== "started" || !setup.completion) return;
                if (setup.async) {
                  yield* setup.completion.pipe(Effect.forkDetach);
                } else {
                  const { exitCode } = yield* setup.completion;
                  if (exitCode !== 0)
                    return yield* new WorktreeSetupScriptFailedError({ worktreePath, exitCode });
                }
              }),
            );
            if (setupResult._tag === "Failure") {
              yield* settleStartFailure({
                signal: "worktree-setup-failure",
                title: "Couldn't set up restored workspace",
                error: setupResult.failure,
                message: setupResult.failure.message,
              });
              return;
            }
            yield* startWithWorkspaceLease(input);
          }),
        };
      }
      const inheritedBackgroundResult = yield* Effect.result(
        projectionStore.getInheritedBackgroundTurnItems({
          threadId: projection.thread.id,
          currentProviderThreadId: providerThread.id,
          currentRunOrdinal: run.ordinal,
        }),
      );
      if (inheritedBackgroundResult._tag === "Failure") {
        if (input.willRetry === true) return yield* inheritedBackgroundResult.failure;
        yield* settleStartFailure({
          signal: "runtime-recovery-read-failure",
          title: "Couldn't read thread state",
          error: inheritedBackgroundResult.failure,
        });
        return;
      }
      const inheritedBackgroundTurnItems = inheritedBackgroundResult.success;
      const providerSessionId = providerThread.providerSessionId;
      const runControls = makeRunControls({
        threadId: projection.thread.id,
        runId: run.id,
        attemptId: attempt.id,
        providerThreadId: providerThread.id,
        runOrdinal: run.ordinal,
        worktreePath: projection.thread.worktreePath,
        inheritedBackgroundTurnItems,
      });
      const { isCurrentAttemptInStatus } = runControls;

      const resolvedPolicy = yield* runtimePolicy
        .resolve({
          thread: projection.thread,
          modelSelection: run.modelSelection,
        })
        .pipe(Effect.result);
      if (resolvedPolicy._tag === "Failure") {
        const error = resolvedPolicy.failure;
        if (error._tag !== "RuntimePolicyAboveCeilingError") return yield* error;
        yield* settleStartFailure({
          signal: "runtime-mode-above-ceiling",
          title: "Thread mode is above the policy limit",
          error,
          message: error.message,
        });
        return;
      }
      const resolvedRuntimePolicy = resolvedPolicy.success;
      if (!(yield* isCurrentAttemptInStatus("starting"))) return;
      const existingSessionProjection = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      const runningProviderTurns = projection.providerTurns.filter(
        (turn) => turn.providerThreadId === providerThread.id && turn.status === "running",
      );
      const abandonedTurns = (() => {
        if (runningProviderTurns.length === 0) return [];
        const previousRuns = projection.runs.filter(
          (previous) =>
            previous.ordinal < run.ordinal && nonCompletingRunStatuses.has(previous.status),
        );
        const previousRunsById = new Map(previousRuns.map((previous) => [previous.id, previous]));
        const previousRunsByActiveAttempt = new Map(
          previousRuns
            .filter((previous) => previous.providerThreadId === providerThread.id)
            .map((previous) => [previous.activeAttemptId, previous]),
        );
        const attemptsById = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
        return runningProviderTurns.flatMap((turn) => {
          if (turn.runAttemptId === null) return [];
          const attempt = attemptsById.get(turn.runAttemptId);
          if (
            attempt !== undefined &&
            (attempt.providerThreadId !== providerThread.id ||
              attempt.providerInstanceId !== providerThread.providerInstanceId ||
              (attempt.nativeThreadId !== undefined &&
                attempt.nativeThreadId !== providerThread.nativeThreadRef?.nativeId))
          )
            return [];
          const previous =
            attempt === undefined
              ? previousRunsByActiveAttempt.get(turn.runAttemptId)
              : previousRunsById.get(attempt.runId);
          return previous !== undefined &&
            turn.nodeId === (attempt?.rootNodeId ?? previous.rootNodeId)
            ? [{ turn, run: previous }]
            : [];
        });
      })();
      const abandonedTurn = abandonedTurns.at(-1)?.turn;
      let providerTurns = projection.providerTurns;
      if (abandonedTurn !== undefined) {
        const liveSession = yield* providerSessions.get(providerSessionId);
        if (Option.isSome(liveSession)) {
          const recovered = yield* Effect.result(
            liveSession.value.interruptTurn({
              providerThread,
              providerTurnId: abandonedTurn.id,
              requestRuntimeRestart: true,
            }),
          );
          if (recovered._tag === "Failure") {
            if (input.willRetry === true) return yield* recovered.failure;
            yield* settleStartFailure({
              signal: "provider-turn-recovery-failure",
              title: "Provider turn recovery failed",
              error: recovered.failure,
            });
            return;
          }
        }
        const completedAt = yield* DateTime.now;
        const repairEvents = yield* Effect.forEach(abandonedTurns, ({ turn, run: abandonedRun }) =>
          Effect.gen(function* () {
            return {
              id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
              type: "provider-turn.updated" as const,
              threadId: projection.thread.id,
              runId: abandonedRun.id,
              nodeId: turn.nodeId,
              providerInstanceId: abandonedRun.providerInstanceId,
              occurredAt: completedAt,
              payload: { ...turn, status: "interrupted" as const, completedAt },
            };
          }),
        );
        const repaired = yield* eventSink.writeIfRunCurrent({
          threadId: projection.thread.id,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: repairEvents,
        });
        if (!repaired.committed) return;
        const repairedTurns = new Map(
          repairEvents.map((event) => [event.payload.id, event.payload]),
        );
        providerTurns = providerTurns.map((turn) => repairedTurns.get(turn.id) ?? turn);
      }
      const sourceOrdinalWithinScope = yield* findBaselineSourceOrdinal(
        projection.runs,
        run,
        (messageId) =>
          projectionStore
            .getTurnItem({ threadId, itemId: idAllocator.derive.userTurnItem({ messageId }) })
            .pipe(Effect.orElseSucceed(() => null)),
        (checkpointId) =>
          projectionStore
            .getThreadRecords(threadId, ["checkpoints"], { checkpointIds: [checkpointId] })
            .pipe(Effect.orElseSucceed(() => ({ checkpoints: [] }))),
      );
      // Opening a session does not prompt the provider, so the workspace is still unchanged.
      const baseline = yield* runExecution.forkBaseline({
        appThread: projection.thread,
        run,
        checkpointScope,
        sourceOrdinalWithinScope,
      });
      const brokenNativeThread = providerThread.status === "error";
      // Opened without the broken native id, a session that was not live starts fresh.
      const opensFreshSession =
        brokenNativeThread &&
        providerThread.nativeThreadRef !== null &&
        !(yield* providerSessions.isLive(providerSessionId));
      const sessionResult = yield* Effect.result(
        providerSessions.open({
          threadId: projection.thread.id,
          providerSessionId,
          modelSelection: run.modelSelection,
          runtimePolicy: resolvedRuntimePolicy,
          ...(existingSessionProjection === undefined
            ? {}
            : { resumeFromSession: existingSessionProjection }),
          ...(providerThread.nativeThreadRef?.nativeId == null || brokenNativeThread
            ? {}
            : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
          ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
            ? {}
            : {
                initialProviderItemIdentityVersion:
                  providerThread.nativeMetadata.itemIdentityVersion,
              }),
        }),
      );
      if (sessionResult._tag === "Failure") {
        const failure = sessionResult.failure;
        const requiresSignIn =
          "cause" in failure &&
          isProviderAdapterOpenSessionError(failure.cause) &&
          failure.cause.requiresSignIn === true;
        const workspaceMissing = failure._tag === "ProviderWorkspaceMissingError";
        if (input.willRetry === true && !requiresSignIn && !workspaceMissing) return yield* failure;
        yield* settleStartFailure({
          signal: "provider-session-open-failure",
          title: "Provider session failed to open",
          error: failure,
          ...(workspaceMissing
            ? { code: WORKSPACE_MISSING_ERROR_CODE, message: failure.message }
            : {}),
        });
        return;
      }
      const session = sessionResult.success;
      if (!(yield* isCurrentAttemptInStatus("starting"))) return;
      const settleResumeUnavailable = () =>
        settleStartFailure({
          signal: "resume-unavailable",
          title: "Native resume is unavailable",
          error: new ProviderAdapter.ProviderResumeUnsupportedError({
            driver: session.driver,
            providerThreadId: providerThread.id,
          }),
        });
      if (
        resumeNative &&
        (continuation === undefined ||
          providerThread.nativeThreadRef === null ||
          continuation.run.providerInstanceId !== providerThread.providerInstanceId ||
          continuation.run.providerThreadId !== providerThread.id ||
          (continuation.attempt?.nativeThreadId !== undefined &&
            continuation.attempt.nativeThreadId !== providerThread.nativeThreadRef.nativeId))
      ) {
        yield* settleResumeUnavailable();
        return;
      }
      // A compaction carries no inline history, so with a full summary still pending the native
      // session holds none of the conversation: compacting it would summarize nothing.
      if (
        session.injectHistory === undefined &&
        providerMessage.attachments.length === 0 &&
        providerMessage.text.trim().toLowerCase() === "/compact" &&
        handoffs.some(
          (handoff) =>
            handoff.strategy === "full_thread_summary" &&
            (providerThread.nativeThreadRef === null ||
              handoff.delivery?.nativeThreadId !== providerThread.nativeThreadRef.nativeId ||
              handoff.delivery.status === "pending"),
        )
      ) {
        const now = yield* DateTime.now;
        yield* writeBeforeStart({
          run,
          attemptId: attempt.id,
          rootNode,
          attempt,
          turnItems: projection.turnItems,
          signal: "empty-compaction",
          status: "failed",
          now,
          startedAt: now,
          providerInstanceId: run.providerInstanceId,
          itemProviderThreadId: providerThread.id,
          item: {
            type: "compaction",
            title: "Nothing to compact yet",
            driver: session.driver,
            summary:
              "This thread's earlier conversation reaches the agent with your next message. Send a message before compacting.",
          },
          providerThreadUpdate: {
            ...providerThread,
            status:
              providerThread.status === "error"
                ? "error"
                : providerThread.nativeThreadRef === null
                  ? "not_loaded"
                  : "idle",
            updatedAt: now,
          },
        });
        return;
      }
      const cutTurn = unsettledStoppedProviderTurn(
        { runs: projection.runs, providerTurns },
        run,
        providerThread,
      );
      if (
        cutTurn !== undefined &&
        session.nativeTurnKept !== undefined &&
        !(yield* (
          session
            .nativeTurnKept({ providerThread, nativeTurnId: cutTurn.nativeTurnId })
            // As when the turn ends: an unknown answer resends the request rather than losing it.
            .pipe(Effect.orElseSucceed(() => false))
        ))
      ) {
        // Settle it as a Stop would: mark the request dropped and take back its inline context, so
        // this turn resends both. Starting again reads the settled state.
        const occurredAt = yield* DateTime.now;
        const allocateEventId = () =>
          idAllocator.allocate.event({ threadId: projection.thread.id });
        // Its attempt starts before it delivers anything, so later inline deliveries are its own,
        // including handoffs carried from an earlier run that they still target.
        const cutStartedAt =
          projection.attempts.find((candidate) => candidate.id === cutTurn.run.activeAttemptId)
            ?.startedAt ?? cutTurn.run.startedAt;
        const settled = yield* eventSink.writeIfRunCurrent({
          threadId: projection.thread.id,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: [
            {
              id: yield* allocateEventId(),
              type: "provider-turn.updated" as const,
              threadId: projection.thread.id,
              runId: cutTurn.run.id,
              nodeId: cutTurn.turn.nodeId,
              providerInstanceId: cutTurn.run.providerInstanceId,
              occurredAt,
              payload: { ...cutTurn.turn, promptDropped: true as const },
            },
            ...(yield* Effect.forEach(
              projection.contextHandoffs.filter(
                (handoff) =>
                  handoff.delivery?.status === "inline" &&
                  handoff.delivery.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
                  (handoff.targetRunId === cutTurn.run.id ||
                    (cutStartedAt !== null &&
                      DateTime.isGreaterThanOrEqualTo(handoff.updatedAt, cutStartedAt))),
              ),
              ({ delivery: _delivery, ...handoff }) =>
                Effect.map(allocateEventId(), (id) => ({
                  id,
                  type: "context-handoff.updated" as const,
                  threadId: projection.thread.id,
                  runId: cutTurn.run.id,
                  providerInstanceId: cutTurn.run.providerInstanceId,
                  occurredAt,
                  payload: { ...handoff, updatedAt: occurredAt },
                })),
            )),
          ],
        });
        if (!settled.committed) return;
        // The restarted start captures the same baseline; never let the two write at once.
        yield* baseline;
        return CUT_TURN_SETTLED;
      }
      const preparedCompaction =
        session.applyPreparedCompaction === undefined ||
        cutTurn !== undefined ||
        abandonedTurn !== undefined ||
        nativeForkTransfer !== undefined ||
        handoffs.length > 0 ||
        sideChatHandoff !== undefined ||
        manualResume ||
        run.freshContext === true ||
        run.restartContinuationOfRunId !== undefined ||
        attempt.reason === "steering_restart" ||
        providerThread.status === "error" ||
        projection.runs.some(
          (other) =>
            other.id !== run.id &&
            other.providerThreadId === providerThread.id &&
            isActiveRun(other),
        )
          ? undefined
          : yield* backgroundCompactions.ready(providerThread.id);
      if (preparedCompaction !== undefined && session.applyPreparedCompaction !== undefined) {
        const applied = yield* applyPreparedCompaction({
          compaction: preparedCompaction,
          sameSession: preparedCompaction.owner === session,
          applyPreparedCompaction: session.applyPreparedCompaction,
          discard: preparedCompaction.owner.discardPreparedCompaction,
          sessionThreshold: yield* (
            session.compactionThreshold?.(preparedCompaction.sourceNativeThreadId) ??
            Effect.undefined
          ),
          message: isCompactionCommandMessage(providerMessage)
            ? "compaction"
            : isSlashCommandMessage(providerMessage)
              ? "other_slash"
              : "normal",
          run,
          rootNode,
          attempt,
          providerThread,
          projection,
          driver: session.driver,
        });
        if (applied === "settled" || applied === "stopped") return;
        if (applied === "switched") {
          yield* baseline;
          return CUT_TURN_SETTLED;
        }
      }
      const loadFromProvider = Effect.fn("ProviderTurnStartService.loadFromProvider")(function* (
        load: Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapter.ProviderAdapterV2Error>,
      ) {
        const loaded = yield* Effect.result(load);
        if (loaded._tag === "Success") return loaded.success;
        if (input.willRetry === true && !outcomeUnknown(loaded.failure)) {
          return yield* loaded.failure;
        }
        yield* settleStartFailure({
          signal: "provider-thread-load-failure",
          title: "Provider turn failed to start",
          error: loaded.failure,
        });
        return undefined;
      });
      let effectiveHandoffs = handoffs;
      let resumeFellBack = false;
      const messageText = withMessageSenderNote(
        providerMessage,
        projectComposerContextForProvider({
          text: providerMessage.text,
          records: providerMessage.context?.records ?? [],
        }),
      );
      const slashCommand = isSlashCommandMessage(providerMessage);
      const goalDriver =
        session.driver === "codex" ||
        session.driver === "claudeAgent" ||
        session.providerSession.capabilities.turns.supportsNativeGoals === true;
      const parsedGoalCommand = parseGoalCommand(providerMessage);
      const goalCommand = goalDriver && parsedGoalCommand !== null;
      // Part of the user text, so every way a turn starts carries it, after the user's own words.
      const userText =
        run.outputSchema === undefined || goalCommand || isProviderCommand(providerMessage)
          ? messageText
          : `${messageText}\n\n${outputInstructions(run.outputSchema)}`;
      const nativeCommand = slashCommand || goalCommand;
      const recoveredAttachments =
        nativeCommand || resumeUnknown || run.freshContext === true
          ? []
          : yield* Effect.gen(function* () {
              const acceptedAttemptIds = new Set(
                projection.providerTurns
                  .filter(isDeliveredProviderTurn)
                  .map((turn) => turn.runAttemptId),
              );
              const attemptsByRun = Map.groupBy(projection.attempts, (source) => source.runId);
              const missedMessages = projection.runs
                .filter(
                  (source) =>
                    source.ordinal < run.ordinal &&
                    source.providerThreadId === providerThread.id &&
                    source.id !== unsentMessage?.runId &&
                    (source.status === "failed" || source.status === "interrupted") &&
                    currentPromptDelivery(
                      source,
                      attemptsByRun.get(source.id) ?? [],
                      acceptedAttemptIds,
                    ).kind === "unsent",
                )
                .toSorted((left, right) => left.ordinal - right.ordinal)
                .map((source) => source.userMessageId);
              if (missedMessages.length === 0) return [];
              const reservedIds = new Set(
                projection.attempts.flatMap((source) =>
                  source.providerThreadId === providerThread.id &&
                  attemptPromptDelivery(source, acceptedAttemptIds) !== "unsent"
                    ? (source.replayedAttachmentIds ?? [])
                    : [],
                ),
              );
              const { messages } = yield* projectionStore.getThreadRecords(
                input.threadId,
                ["messages"],
                {
                  messageIds: missedMessages,
                  messageRoles: ["user"],
                },
              );
              const byId = new Map(messages.map((source) => [source.id, source]));
              const missed = missedMessages.flatMap(
                (messageId) => byId.get(messageId)?.attachments ?? [],
              );
              const sized = new Map(
                providerMessage.attachments.map((attachment) => [attachment.id, attachment]),
              );
              const recovered = new Map<string, (typeof providerMessage.attachments)[number]>();
              for (const attachment of missed) {
                if (reservedIds.has(attachment.id) || recovered.has(attachment.id)) continue;
                if (!sized.has(attachment.id)) {
                  if (
                    getProviderAttachmentLimitError([...sized.values(), attachment]) !== undefined
                  )
                    continue;
                  sized.set(attachment.id, attachment);
                }
                recovered.set(attachment.id, attachment);
              }
              return [...recovered.values()];
            });
      const attachments =
        recoveredAttachments.length === 0
          ? providerMessage.attachments
          : [
              ...new Map(
                [...recoveredAttachments, ...providerMessage.attachments].map((attachment) => [
                  attachment.id,
                  attachment,
                ]),
              ).values(),
            ];
      const replayedAttachmentIds = new Set([
        ...recoveredAttachments.map((attachment) => attachment.id),
        ...(unsentMessage?.attachments.map((attachment) => attachment.id) ?? []),
      ]);
      // The provider turn marks cancellation work delivered; restart continuations use their own text or resume natively.
      const noteContinuation = isRestartNoteContinuation(
        run,
        projection.runs,
        projection.providerTurns,
        projection.attempts,
      );
      let compactionMessageIdSet: ReadonlySet<string> | undefined;
      const compactionMessageIds = () =>
        (compactionMessageIdSet ??= new Set(
          projection.messages.filter(isSlashCommandMessage).map((candidate) => candidate.id),
        ));
      const restartCancelledWork = pendingRestartCancelledBackgroundWork({
        runs: projection.runs,
        providerTurns: projection.providerTurns,
        compactionMessageIds,
        run,
        attempts: projection.attempts,
      });
      // The turn start context omits settled tasks, so read them only after a Stop disposed some.
      // A failed read fails the start: a turn that ran without the note would count as telling it.
      const stoppedRunIds = projection.runs
        .filter(
          (source) => source.providerThreadId === run.providerThreadId && cohortWasStopped(source),
        )
        .map((source) => source.id);
      const stoppedTasks =
        stoppedRunIds.length === 0 || compactionMessageIds().has(run.userMessageId)
          ? []
          : pendingStoppedDelegatedTasks({
              providerThreadId: run.providerThreadId,
              runs: projection.runs,
              providerTurns: projection.providerTurns,
              attempts: projection.attempts,
              compactionMessageIds: compactionMessageIds(),
              subagents: (yield* projectionStore.getThreadRecords(
                projection.thread.id,
                ["subagents"],
                { subagentRunIds: stoppedRunIds },
              )).subagents,
            });
      const restartNote = [
        previousTurnInterruptedOnFailure({ run, runs: projection.runs, providerTurns }) &&
        !compactionMessageIds().has(run.userMessageId)
          ? SERVER_FAILURE_INTERRUPT_NOTE
          : "",
        restartCancelledWork.length === 0
          ? ""
          : restartCancelledBackgroundWorkNote(restartCancelledWork),
        stoppedTasks.length === 0 ? "" : stoppedDelegatedTasksNote(stoppedTasks),
      ]
        .filter((part) => part !== "")
        .join("\n\n");
      const tokenCap = yield* handoffTokenCapConfig.pipe(
        Effect.orElseSucceed(() => DEFAULT_HANDOFF_TOKEN_CAP),
      );
      const handoffContextForThread = (loadedProviderThread: OrchestrationV2ProviderThread) => {
        const measuredContext = latestNativeContextUsage(projection, providerThread);
        const previousSelection =
          measuredContext?.modelSelection ??
          projection.runs.findLast(
            (source) =>
              source.ordinal < run.ordinal &&
              source.startedAt !== null &&
              source.providerThreadId === providerThread.id,
          )?.modelSelection;
        const sameSelection =
          previousSelection === undefined ||
          modelSelectionsEqual(previousSelection, run.modelSelection);
        const sameNativeThread =
          loadedProviderThread.nativeThreadRef?.nativeId ===
          providerThread.nativeThreadRef?.nativeId;
        const threadUsage = loadedProviderThread.contextUsage ?? providerThread.contextUsage;
        const previousUsage = measuredContext
          ? { ...threadUsage, ...measuredContext.usage }
          : threadUsage;
        const reuseTelemetry =
          sameSelection ||
          (previousSelection !== undefined &&
            session.canReuseContextUsage?.(previousSelection, run.modelSelection) === true);
        const knownModelWindow = session.getModelContextWindow?.(
          run.modelSelection,
          resolvedRuntimePolicy.cwd,
        );
        const handoffUsage = contextUsageForHandoff({
          sameNativeThread,
          sameSelection,
          reuseTelemetry,
          previousUsage,
          knownModelWindow,
        });
        const settledHandoffs = projection.contextHandoffs.filter(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId &&
            handoff.delivery?.status !== "pending",
        );
        const deliveredItemIds = new Set(
          settledHandoffs.flatMap((handoff) => handoff.delivery?.itemIds ?? []),
        );
        const coveredItemIds = new Set([
          ...deliveredItemIds,
          ...settledHandoffs.flatMap((handoff) => handoff.delivery?.omittedItemIds ?? []),
        ]);
        const droppedAttemptIds = new Set(
          projection.providerTurns
            .filter((turn) => !isDeliveredProviderTurn(turn))
            .map((turn) => turn.runAttemptId),
        );
        const acceptedAttempts = projection.attempts.filter(
          (source) =>
            source.providerThreadId === providerThread.id && deliveredAttemptIds.has(source.id),
        );
        const nativeInputRunIds = new Set(
          acceptedAttempts
            .filter(
              (source) =>
                source.nativeThreadId !== undefined &&
                source.nativeThreadId === loadedProviderThread.nativeThreadRef?.nativeId,
            )
            .map((source) => source.runId),
        );
        const legacyInputRunIds = new Set(
          acceptedAttempts
            .filter((source) => source.nativeThreadId === undefined)
            .map((source) => source.runId),
        );
        const legacyRecoveredRunIds = new Set(
          projection.runs
            .filter(
              (source) =>
                source.providerThreadId === providerThread.id &&
                settledHandoffs.some(
                  (handoff) =>
                    handoff.strategy === "full_thread_summary" &&
                    handoff.fromProviderThreadIds.includes(providerThread.id) &&
                    source.ordinal >= handoff.coveredRunOrdinals.from &&
                    source.ordinal <= handoff.coveredRunOrdinals.to,
                ),
            )
            .map((source) => source.id),
        );
        const rolledBackRunIds = new Set(
          projection.runs
            .filter((source) => source.status === "rolled_back")
            .map((source) => source.id),
        );
        // Row identity survives recovery; only accepted native input and delivered history occupy the new session.
        const nativeContextEstimate = Effect.gen(function* () {
          return sameNativeThread
            ? (yield* projectionStore.getTurnStartHistory(input.threadId)).reduce((sum, item) => {
                const acceptedNatively =
                  item.providerThreadId === providerThread.id &&
                  item.runId !== null &&
                  (nativeInputRunIds.has(item.runId) ||
                    (legacyInputRunIds.has(item.runId) &&
                      !coveredItemIds.has(item.id) &&
                      !legacyRecoveredRunIds.has(item.runId) &&
                      !rolledBackRunIds.has(item.runId)));
                if (item.runId === run.id || (!acceptedNatively && !deliveredItemIds.has(item.id)))
                  return sum;
                const historical = historicalMessage(item);
                const nativeAttachments =
                  item.type === "user_message" && acceptedNatively
                    ? attachmentTokenAllowance(item.attachments)
                    : 0;
                return (
                  sum +
                  (historical === null ? 0 : estimateTextTokens(historical.text)) +
                  nativeAttachments
                );
              }, 0)
            : 0;
        });
        const modelContextWindow =
          knownModelWindow ??
          (handoffUsage !== null || reuseTelemetry ? previousUsage?.maxTokens : undefined);
        const budgetProviderThread = {
          ...loadedProviderThread,
          contextUsage: handoffUsage,
        };
        // The resume fallback summary already covers every earlier run in order. A
        // retry copy after it would rank older missed requests as the newest history.
        const missedRuns = projection.runs.filter(
          (source) =>
            (!resumeFellBack || rewoundHandoff !== undefined) &&
            source.ordinal < run.ordinal &&
            source.providerThreadId === providerThread.id &&
            source.id !== unsentMessage?.runId &&
            (source.status === "failed" ||
              source.status === "interrupted" ||
              (source.status === "cancelled" && droppedAttemptIds.has(source.activeAttemptId))) &&
            !deliveredAttemptIds.has(source.activeAttemptId),
        );
        const missedRunIds = new Set(missedRuns.map((source) => source.id));
        return {
          sameNativeThread,
          handoffUsage,
          deliveredItemIds,
          coveredItemIds,
          acceptedAttempts,
          nativeInputRunIds,
          legacyInputRunIds,
          missedRuns,
          missedRunIds,
          budget: Effect.gen(function* () {
            return handoffBudget({
              tokenCap,
              modelContextWindow,
              userText: restartNote === "" ? userText : `${restartNote}\n\n${userText}`,
              attachments,
              providerThread: budgetProviderThread,
              nativeContextEstimate:
                budgetProviderThread.contextUsage?.usedTokens === undefined
                  ? yield* nativeContextEstimate
                  : 0,
            });
          }),
        };
      };
      const prepareRetryHandoff = Effect.fn("ProviderTurnStartService.prepareRetryHandoff")(
        function* (context: ReturnType<typeof handoffContextForThread>) {
          const { missedRunIds, coveredItemIds, missedRuns } = context;
          const missedItems =
            missedRunIds.size === 0
              ? []
              : (yield* projectionStore.getTurnStartHistory(input.threadId, [
                  ...missedRunIds,
                ])).filter(
                  (item) =>
                    item.runId !== null &&
                    missedRunIds.has(item.runId) &&
                    !coveredItemIds.has(item.id) &&
                    historicalMessage(item) !== null,
                );
          const retryHandoff =
            missedItems.length === 0
              ? []
              : [
                  yield* contextHandoffService.prepareProviderHandoff({
                    threadId: projection.thread.id,
                    targetRunId: run.id,
                    transferId: null,
                    fromProviderThreadIds: [providerThread.id],
                    toProviderThreadId: providerThread.id,
                    fromProviderInstanceId: run.providerInstanceId,
                    toProviderInstanceId: run.providerInstanceId,
                    coveredRunOrdinals: {
                      from: missedRuns[0]!.ordinal,
                      to: missedRuns.at(-1)!.ordinal,
                    },
                    strategy: "delta_since_target_last_seen",
                    items: missedItems,
                    runs: projection.runs,
                    createdAt: yield* DateTime.now,
                  }),
                ];
          return retryHandoff;
        },
      );
      const prepareRecoveryHandoff = Effect.fn("ProviderTurnStartService.prepareRecoveryHandoff")(
        function* () {
          const transferId = yield* idAllocator.allocate.contextTransfer({
            sourceThreadId: projection.thread.id,
            targetThreadId: projection.thread.id,
            type: "provider_resume_fallback",
          });
          const createdAt = yield* DateTime.now;
          const history = yield* projectionStore.getTurnStartHistory(input.threadId);
          const boundary =
            run.freshContext === true
              ? run.ordinal
              : contextBoundaryOrdinal({ runs: projection.runs, turnItems: history });
          const keptRuns = new Set(
            projection.runs
              .filter(
                (source) =>
                  source.ordinal >= boundary &&
                  source.ordinal < run.ordinal &&
                  source.status !== "rolled_back" &&
                  !isScheduledFreshRun(source, history),
              )
              .map((source) => source.id),
          );
          const keptItems = ContextHandoffService.visibleConversationItems(
            projection,
            history,
          ).filter((item) => (item.runId === null ? boundary === 0 : keptRuns.has(item.runId)));
          const handoff = yield* contextHandoffService.prepareProviderHandoff({
            threadId: projection.thread.id,
            targetRunId: run.id,
            transferId,
            fromProviderThreadIds: [providerThread.id],
            toProviderThreadId: providerThread.id,
            fromProviderInstanceId: providerThread.providerInstanceId,
            toProviderInstanceId: run.providerInstanceId,
            coveredRunOrdinals: ContextHandoffService.visibleDeltaRunOrdinals(
              projection,
              keptItems,
            ),
            strategy: "full_thread_summary",
            runs: projection.runs,
            items: [
              ...(boundary === 0
                ? yield* ContextHandoffService.readInheritedHandoffItems(
                    projectionStore,
                    projection.thread,
                  )
                : []),
              ...keptItems,
            ],
            createdAt,
          });
          return { handoff, transferId, createdAt };
        },
      );
      const recoveryHandoff = yield* Effect.cached(prepareRecoveryHandoff());
      const withRecoveryHandoff = (handoff: OrchestrationV2ContextHandoff) => {
        if (handoff === rewoundHandoff) return effectiveHandoffs;
        // Delivery ranks later handoffs as newer history. Pending handoffs from
        // earlier runs predate this summary; handoffs for this run (provider-switch
        // delta, merge-back) are newer and must stay last.
        return [
          ...effectiveHandoffs.filter((candidate) => candidate.targetRunId !== run.id),
          handoff,
          ...effectiveHandoffs.filter((candidate) => candidate.targetRunId === run.id),
        ];
      };
      let resumedRetryHandoff: ReadonlyArray<OrchestrationV2ContextHandoff> | undefined;
      let resumedHandoffContext: ReturnType<typeof handoffContextForThread> | undefined;
      let portableForkFallback: OrchestrationV2ContextHandoff | undefined;
      let recoveryTurnItem: OrchestrationV2TurnItem | undefined;
      // The summary handoff, its transfer and the item showing it, for a turn moved to a fresh session.
      const recoveryRecords = Effect.fn("ProviderTurnStartService.recoveryRecords")(function* () {
        if (rewoundHandoff !== undefined)
          return { handoff: rewoundHandoff, turnItem: undefined, events: [] };
        const { handoff, transferId, createdAt } = yield* recoveryHandoff;
        const previousRun = projection.runs.findLast(
          (candidate) =>
            candidate.providerThreadId === providerThread.id &&
            candidate.ordinal < run.ordinal &&
            candidate.startedAt !== null,
        );
        // Stable per run so a retried start reuses the reserved run-start position.
        const handoffTurnItemId = idAllocator.derive.runSignalTurnItem({
          runId,
          signal: "resume-fallback-handoff",
        });
        const handoffTurnItem: OrchestrationV2TurnItem = {
          id: handoffTurnItemId,
          threadId: projection.thread.id,
          runId,
          nodeId: rootNode.id,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          // The summary is delivered ahead of this run's own handoffs and message.
          ordinal: yield* turnItemPositions.allocate({
            threadId: projection.thread.id,
            turnItemId: handoffTurnItemId,
            runId,
            runOrdinal: run.ordinal,
            placement: "run_start",
          }),
          status: "completed",
          title: "Recovered context",
          startedAt: createdAt,
          completedAt: createdAt,
          updatedAt: createdAt,
          type: "handoff",
          contextHandoffId: handoff.id,
          fromProviderThreadIds: handoff.fromProviderThreadIds,
          toProviderThreadId: handoff.toProviderThreadId,
          fromProviderInstanceIds: [providerThread.providerInstanceId],
          toProviderInstanceId: run.providerInstanceId,
          fromModelSelections: previousRun === undefined ? [] : [previousRun.modelSelection],
          toModel: run.modelSelection.model,
          strategy: handoff.strategy,
          summary: handoff.summaryText,
        };
        const events: Array<OrchestrationV2DomainEvent> = [
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-handoff.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: handoff,
          },
          {
            id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
            type: "context-transfer.updated",
            threadId: projection.thread.id,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: createdAt,
            payload: {
              id: transferId,
              type: "provider_handoff",
              sourceThreadId: projection.thread.id,
              targetThreadId: projection.thread.id,
              sourcePoint: { threadId: projection.thread.id },
              basePoint: null,
              sourceProviderInstanceId: providerThread.providerInstanceId,
              targetProviderInstanceId: run.providerInstanceId,
              targetRunId: run.id,
              status: "resolved_portable",
              resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
              createdBy: "system",
              error: null,
              createdAt,
              updatedAt: createdAt,
              consumedAt: null,
            },
          },
        ];
        return { handoff, turnItem: handoffTurnItem, events };
      });
      // A fresh session would orphan background work still running on the native thread.
      const hasPendingWork = (thread: OrchestrationV2ProviderThread) =>
        session.hasPendingBackgroundWorkForThread?.(thread, { includeSubagents: true }) ??
        session.hasPendingBackgroundWork ??
        Effect.succeed(false);
      const loadedProviderThread = yield* Effect.gen(function* () {
        if (nativeForkTransfer !== undefined) {
          let sourceProjection = yield* projectionStore.getThreadRecords(
            nativeForkTransfer.sourceThreadId,
            ["runs", "providerThreads", "attempts", "providerTurns"],
          );
          const sourceRun = sourceProjection.runs.find(
            (candidate) => candidate.id === nativeForkTransfer.sourcePoint.runId,
          );
          const sourceProviderThread = sourceProjection.providerThreads.find(
            (candidate) => candidate.id === sourceRun?.providerThreadId,
          );
          const sourceAttempt = sourceProjection.attempts.find(
            (candidate) => candidate.id === sourceRun?.activeAttemptId,
          );
          const sourceProviderTurn =
            latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceAttempt?.id) ??
            sourceProjection.providerTurns.find(
              (candidate) => candidate.id === sourceAttempt?.providerTurnId,
            );
          if (sourceRun === undefined || sourceProviderThread === undefined) {
            return yield* new ProviderTurnStartError({
              runId,
              cause: `Native fork transfer ${nativeForkTransfer.id} has no source provider execution.`,
            });
          }
          // The source may have started a turn after dispatch planned this fork.
          const sourceBusy = sourceProjection.runs.some(
            (candidate) => candidate.ordinal > sourceRun.ordinal && isActiveRun(candidate),
          );
          let nativeForkFailure: string | undefined;
          if (
            (sourceRun.status === "completed" || sourceRun.status === "waiting") &&
            (!sourceBusy ||
              canForkBusySourceNatively(
                session.providerSession.capabilities,
                sourceProviderTurn?.nativeTurnRef != null,
              ))
          ) {
            const rolledBackAttemptIds = new Set(
              sourceProjection.attempts
                .filter((attempt) =>
                  sourceProjection.runs.some(
                    (candidate) =>
                      candidate.id === attempt.runId && candidate.status === "rolled_back",
                  ),
                )
                .map((attempt) => attempt.id),
            );
            const forked = yield* Effect.result(
              session.forkThread({
                sourceProviderThread,
                sourceProviderTurns: sourceProjection.providerTurns.filter(
                  (turn) =>
                    turn.runAttemptId === null || !rolledBackAttemptIds.has(turn.runAttemptId),
                ),
                targetThreadId: projection.thread.id,
                modelSelection: run.modelSelection,
                runtimePolicy: resolvedRuntimePolicy,
                ...(sourceProviderTurn === undefined
                  ? {}
                  : { providerTurnId: sourceProviderTurn.id }),
              }),
            );
            if (forked._tag === "Success") return forked.success;
            if (input.willRetry === true) return yield* forked.failure;
            if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
            yield* Effect.logWarning("Starting a native fork in a fresh native session", {
              driver: session.driver,
              providerThreadId: providerThread.id,
              sourceProviderThreadId: sourceProviderThread.id,
              runId,
              errorTag: forked.failure._tag,
            });
            nativeForkFailure = makeProviderFailure({
              cause: forked.failure,
              message: startFailureMessage(forked.failure),
              class: "provider_error",
            }).message;
            sourceProjection = {
              ...sourceProjection,
              ...(yield* projectionStore.getThreadRecords(nativeForkTransfer.sourceThreadId, [
                "runs",
                "attempts",
              ])),
            };
          }
          const nativeForkFailed = nativeForkFailure !== undefined;
          const sourceItems = yield* ContextHandoffService.readForkHistoryItems(
            projectionStore,
            sourceProjection,
            sourceRun,
            projection.thread,
          );
          const createdAt = yield* DateTime.now;
          const handoff = yield* contextHandoffService.prepareProviderHandoff({
            threadId: projection.thread.id,
            targetRunId: run.id,
            transferId: nativeForkTransfer.id,
            fromProviderThreadIds: [sourceProviderThread.id],
            toProviderThreadId: providerThread.id,
            fromProviderInstanceId: sourceRun.providerInstanceId,
            toProviderInstanceId: run.providerInstanceId,
            coveredRunOrdinals: ContextHandoffService.visibleDeltaRunOrdinals(
              sourceProjection,
              sourceItems,
            ),
            strategy: "full_thread_summary",
            items: sourceItems,
            runs: sourceProjection.runs,
            createdAt,
          });
          const loaded = yield* loadFromProvider(
            session.ensureThread({
              threadId: projection.thread.id,
              title: projection.thread.title,
              modelSelection: run.modelSelection,
              runtimePolicy: resolvedRuntimePolicy,
              providerSessionId,
              existingProviderThread: nativeForkFailed
                ? { ...providerThread, nativeThreadRef: null, forkedFrom: null }
                : { ...providerThread, forkedFrom: null },
              ...(nativeForkFailed ? { forceNewNativeThread: true } : {}),
            }),
          );
          if (loaded === undefined) return undefined;
          portableForkFallback = handoff;
          effectiveHandoffs = [handoff, ...effectiveHandoffs];
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-handoff.updated",
                threadId: projection.thread.id,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: createdAt,
                payload: handoff,
              },
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-transfer.updated",
                threadId: projection.thread.id,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: createdAt,
                payload: {
                  ...nativeForkTransfer,
                  targetProviderInstanceId: run.providerInstanceId,
                  status: "resolved_portable",
                  resolution: { strategy: "portable_context", contextHandoffId: handoff.id },
                  error: null,
                  updatedAt: createdAt,
                },
              },
              ...(nativeForkFailure === undefined
                ? []
                : [
                    {
                      id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                      type: "turn-item.updated" as const,
                      threadId: projection.thread.id,
                      runId: run.id,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: createdAt,
                      payload: {
                        id: idAllocator.derive.runSignalTurnItem({
                          runId,
                          signal: "native-fork-fallback",
                        }),
                        threadId: projection.thread.id,
                        runId,
                        nodeId: rootNode.id,
                        providerThreadId: providerThread.id,
                        providerTurnId: null,
                        nativeItemRef: null,
                        parentItemId: null,
                        ordinal:
                          Math.max(
                            0,
                            ...projection.turnItems
                              .filter((item) => item.runId === runId)
                              .map((item) => item.ordinal),
                          ) + 1,
                        status: "completed" as const,
                        title: "Native fork failed",
                        startedAt: createdAt,
                        completedAt: createdAt,
                        updatedAt: createdAt,
                        type: "system_notice" as const,
                        message: `Could not fork the source conversation natively (${nativeForkFailure}). Started a fresh session with its history.`,
                      },
                    },
                  ]),
            ],
          });
          return loaded;
        }
        if (providerThread.nativeThreadRef === null) {
          // Pass the stored provider row for adoption; adapter-minted duplicates make activeProviderThreadId flap.
          return yield* loadFromProvider(
            session.ensureThread({
              threadId: projection.thread.id,
              title: projection.thread.title,
              modelSelection: run.modelSelection,
              runtimePolicy: resolvedRuntimePolicy,
              providerSessionId,
              existingProviderThread: providerThread,
            }),
          );
        }
        const uncertainDelivery = projection.contextHandoffs.some(
          (handoff) =>
            handoff.toProviderThreadId === providerThread.id &&
            handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
            handoff.delivery?.status === "pending",
        );
        const rejectedHistory = yield* Effect.gen(function* () {
          if (session.driver !== "codex") return false;
          const acceptedAttemptIds = new Set(
            projection.providerTurns
              .filter(isDeliveredProviderTurn)
              .map((turn) => turn.runAttemptId),
          );
          const previous = projection.runs.findLast(
            (source) =>
              source.providerThreadId === providerThread.id &&
              source.ordinal < run.ordinal &&
              source.activeAttemptId !== null &&
              acceptedAttemptIds.has(source.activeAttemptId),
          );
          if (
            previous === undefined ||
            (previous.status !== "failed" &&
              previous.status !== "interrupted" &&
              previous.status !== "cancelled")
          )
            return false;
          const previousAttempt = projection.attempts.find(
            (source) => source.id === previous.activeAttemptId,
          );
          if (previousAttempt === undefined) return false;
          if (previousAttempt.nativeThreadId !== undefined) {
            if (previousAttempt.nativeThreadId !== providerThread.nativeThreadRef?.nativeId)
              return false;
          } else if (
            projection.contextHandoffs.some(
              (handoff) =>
                handoff.toProviderThreadId === providerThread.id &&
                handoff.strategy === "full_thread_summary" &&
                handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId &&
                handoff.coveredRunOrdinals.to >= previous.ordinal,
            )
          )
            return false;
          // The native resume RPC can succeed while persisted input still rejects every turn.
          return (yield* projectionStore.getTurnStartHistory(input.threadId, [previous.id])).some(
            (item) =>
              item.type === "error" &&
              item.nodeId === previous.rootNodeId &&
              (item.failure.code === "invalid_encrypted_content" ||
                classifyCodexManagedError(item.failure.message)?.code ===
                  "invalid_encrypted_content"),
          );
        });
        const failForPendingWork = loadFromProvider(
          Effect.fail(
            new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId: projection.thread.id,
              providerThreadId: providerThread.id,
              runId,
              cause: new ContextHandoffBackgroundWorkError(),
            }),
          ),
        );
        if (rejectedHistory && (yield* hasPendingWork(providerThread))) {
          return yield* failForPendingWork;
        }
        // A provider that cannot truncate rolls back into a fresh native session holding none of the kept turns.
        const nativeSessionLacksKeptTurns =
          run.freshContext !== true &&
          rewoundHandoff === undefined &&
          !session.providerSession.capabilities.checkpointing.providerCanRollbackConversation &&
          session.providerSession.capabilities.context.canConsumeHandoffSummaries &&
          nativeSessionMissesKeptTurns(projection, providerThread, run);
        // Dispatch prepares no import handoff for a session import: its history is in the native session.
        const importedNativeSession =
          projection.thread.historyOrigin === "v1_import" &&
          !projection.providerTurns.some(
            (turn) => turn.providerThreadId === providerThread.id && isDeliveredProviderTurn(turn),
          ) &&
          !projection.contextHandoffs.some(
            (handoff) =>
              handoff.toProviderThreadId === providerThread.id &&
              handoff.strategy === "manual_context",
          );
        if (
          run.restartContinuationOfRunId !== undefined &&
          session.retryRestartLoad !== undefined
        ) {
          yield* session.retryRestartLoad({
            providerThread,
            runId: run.restartContinuationOfRunId,
            retryRunId: run.id,
          });
        }
        const nativeSessionUnprompted =
          nativeSessionLacksKeptTurns &&
          !projection.attempts.some(
            (source) => source.nativeThreadId === providerThread.nativeThreadRef?.nativeId,
          ) &&
          !projection.contextHandoffs.some(
            (handoff) =>
              handoff.delivery?.nativeThreadId === providerThread.nativeThreadRef?.nativeId,
          );
        const resumed = yield* Effect.result(
          uncertainDelivery ||
            (nativeSessionLacksKeptTurns && !nativeSessionUnprompted) ||
            rejectedHistory
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: session.driver,
                  threadId: projection.thread.id,
                  providerThreadId: providerThread.id,
                  runId,
                  cause: uncertainDelivery
                    ? "Uncertain native history injection"
                    : nativeSessionLacksKeptTurns
                      ? "Native session holds none of the kept conversation"
                      : "Rejected native history",
                }),
              )
            : session.resumeThread({
                providerThread,
                threadId: projection.thread.id,
                modelSelection: run.modelSelection,
                runtimePolicy: resolvedRuntimePolicy,
                importedNativeSession,
                ...(run.restartContinuationOfRunId === undefined
                  ? {}
                  : { restartContinuationRunId: run.id }),
              }),
        );
        if (resumed._tag === "Success" && nativeSessionLacksKeptTurns) {
          const {
            handoff,
            turnItem: handoffTurnItem,
            events: recoveryEventList,
          } = yield* recoveryRecords();
          const recoveryWrite = yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: "starting",
            events: recoveryEventList,
          });
          if (!recoveryWrite.committed) return undefined;
          effectiveHandoffs = withRecoveryHandoff(handoff);
          resumeFellBack = true;
          recoveryTurnItem = handoffTurnItem;
          return resumed.success;
        }
        if (resumed._tag === "Success") {
          if (resumeUnknown) return resumed.success;
          const context = handoffContextForThread(resumed.success);
          context.budget = yield* Effect.cached(context.budget);
          resumedHandoffContext = context;
          resumedRetryHandoff = yield* prepareRetryHandoff(context);
          const fits = yield* deliverContextHandoffs({
            handoffs: [...handoffs, ...resumedRetryHandoff],
            providerThread: { ...resumed.success, id: providerThread.id },
            budget: context.budget,
            deferInline: slashCommand,
            alreadyDeliveredItemIds: context.deliveredItemIds,
            persist: () => Effect.void,
          }).pipe(
            Effect.as(true),
            Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
          );
          if (fits) return resumed.success;
          const freshThread = { ...resumed.success, nativeThreadRef: null };
          const freshContext = handoffContextForThread(freshThread);
          const handoff = rewoundHandoff ?? (yield* recoveryHandoff).handoff;
          const fitsFresh = yield* deliverContextHandoffs({
            handoffs: withRecoveryHandoff(handoff),
            providerThread: freshThread,
            budget: freshContext.budget,
            alreadyDeliveredItemIds: freshContext.deliveredItemIds,
            persist: () => Effect.void,
          }).pipe(
            Effect.as(true),
            Effect.catchTags({ ContextHandoffBudgetError: () => Effect.succeed(false) }),
          );
          if (!fitsFresh) return resumed.success;
          if (yield* hasPendingWork(resumed.success)) return yield* failForPendingWork;
        }
        resumedHandoffContext = undefined;
        resumedRetryHandoff = rewoundHandoff === undefined ? [] : undefined;
        if (!(yield* isCurrentAttemptInStatus("starting"))) return undefined;
        // Another client is still writing to the native thread, or the provider may have
        // resumed it without answering. A fresh session would split the conversation.
        if (
          resumed._tag === "Failure" &&
          (resumed.failure._tag === "ProviderAdapterThreadInUseError" ||
            outcomeUnknown(resumed.failure))
        ) {
          return yield* loadFromProvider(Effect.fail(resumed.failure));
        }
        if (resumeUnknown) {
          yield* settleResumeUnavailable();
          return;
        }

        yield* Effect.logWarning("Recovering provider context in a fresh native session", {
          driver: session.driver,
          providerThreadId: providerThread.id,
          runId,
          reason: uncertainDelivery
            ? "uncertain_history_delivery"
            : nativeSessionLacksKeptTurns
              ? "native_session_lacks_kept_turns"
              : rejectedHistory
                ? "rejected_native_history"
                : resumed._tag === "Success"
                  ? "handoff_budget_exhausted"
                  : "resume_failed",
          errorTag: resumed._tag === "Failure" ? resumed.failure._tag : "ContextHandoffBudgetError",
        });
        // Until a replacement starts, a retry must not resume or prompt the abandoned native
        // session, even when opening the replacement fails (an initialize timeout).
        if (providerThread.status !== "error") {
          const abandonedAt = yield* DateTime.now;
          const abandoned = yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: "starting",
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "provider-thread.updated",
                threadId: projection.thread.id,
                driver: session.driver,
                providerInstanceId: providerThread.providerInstanceId,
                occurredAt: abandonedAt,
                payload: { ...providerThread, status: "error", updatedAt: abandonedAt },
              },
            ],
          });
          if (!abandoned.committed) return undefined;
        }
        yield* providerSessions.forgetLoadedProviderThread({
          providerSessionId: session.providerSessionId,
          threadId: projection.thread.id,
          providerThread,
          modelSelection: run.modelSelection,
          runtimePolicy: resolvedRuntimePolicy,
        });
        const replacement = yield* loadFromProvider(
          session.ensureThread({
            threadId: projection.thread.id,
            title: projection.thread.title,
            modelSelection: run.modelSelection,
            runtimePolicy: resolvedRuntimePolicy,
            providerSessionId,
            // Clear the native ref to force a fresh session while preserving row identity.
            existingProviderThread: { ...providerThread, nativeThreadRef: null },
            // A fresh session that never loaded the broken history needs no replacement.
            ...(opensFreshSession && resumed._tag === "Failure"
              ? {}
              : { forceNewNativeThread: true }),
          }),
        );
        if (replacement === undefined) return undefined;
        if (
          replacement.nativeThreadRef?.nativeId != null &&
          replacement.nativeThreadRef.driver === providerThread.nativeThreadRef?.driver &&
          replacement.nativeThreadRef.nativeId === providerThread.nativeThreadRef.nativeId
        ) {
          // Never retried. Forget the load first, or the next turn would skip resume and start on
          // the reused session without this error or the recovery handoff.
          yield* providerSessions.forgetLoadedProviderThread({
            providerSessionId: session.providerSessionId,
            threadId: projection.thread.id,
            providerThread: replacement,
            modelSelection: run.modelSelection,
            runtimePolicy: resolvedRuntimePolicy,
          });
          yield* settleStartFailure({
            signal: "provider-thread-load-failure",
            title: "Provider turn failed to start",
            error: new ProviderAdapter.ProviderAdapterProtocolError({
              driver: session.driver,
              detail:
                "the provider returned its existing session when asked for a fresh one, so the conversation context could not be moved to a new session",
            }),
          });
          return undefined;
        }
        const {
          handoff,
          turnItem: handoffTurnItem,
          events: recoveryEventList,
        } = yield* recoveryRecords();
        const replacementWrite = yield* eventSink.writeIfRunCurrent({
          threadId: projection.thread.id,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: recoveryEventList,
        });
        if (!replacementWrite.committed) return undefined;
        effectiveHandoffs = withRecoveryHandoff(handoff);
        resumeFellBack = true;
        recoveryTurnItem = handoffTurnItem;
        return replacement;
      });
      if (loadedProviderThread === undefined) return;
      if (!(yield* isCurrentAttemptInStatus("starting"))) {
        return;
      }
      if (
        resumeNative &&
        !resumeFellBack &&
        loadedProviderThread.nativeThreadRef?.nativeId !== providerThread.nativeThreadRef?.nativeId
      ) {
        yield* settleResumeUnavailable();
        return;
      }
      const now = yield* DateTime.now;
      const handoffContext = resumedHandoffContext ?? handoffContextForThread(loadedProviderThread);
      const {
        sameNativeThread,
        handoffUsage,
        deliveredItemIds,
        acceptedAttempts,
        nativeInputRunIds,
        legacyInputRunIds,
        budget,
      } = handoffContext;
      const retryHandoff = resumeUnknown
        ? []
        : (resumedRetryHandoff ?? (yield* prepareRetryHandoff(handoffContext)));
      const carriesPendingContext =
        effectiveHandoffs.length > 0 ||
        retryHandoff.length > 0 ||
        sideChatHandoff !== undefined ||
        restartNote !== "" ||
        noteContinuation;
      // Pending context turns the resume into a prompted turn, which needs no native resume.
      if (
        resumeNative &&
        session.resumeTurn === undefined &&
        !carriesPendingContext &&
        !resumeFellBack &&
        attachments.length === 0
      ) {
        yield* settleResumeUnavailable();
        return;
      }
      const runningProviderThread: OrchestrationV2ProviderThread = {
        ...loadedProviderThread,
        contextUsage: handoffUsage,
        id: providerThread.id,
        driver: session.driver,
        providerInstanceId: run.providerInstanceId,
        providerSessionId,
        appThreadId: projection.thread.id,
        ownerNodeId: providerThread.ownerNodeId,
        firstRunOrdinal: providerThread.firstRunOrdinal ?? run.ordinal,
        lastRunOrdinal: run.ordinal,
        handoffIds:
          portableForkFallback === undefined
            ? providerThread.handoffIds
            : [...providerThread.handoffIds, portableForkFallback.id],
        forkedFrom: portableForkFallback === undefined ? providerThread.forkedFrom : null,
        status: "active",
        createdAt: providerThread.createdAt,
        updatedAt: now,
      };
      const runningRun: OrchestrationV2Run = {
        ...run,
        ...(rewoundHandoff === undefined ? {} : { contextHandoffId: rewoundHandoff.id }),
        status: "running",
        startedAt: run.startedAt ?? now,
      };
      const runningAttempt: OrchestrationV2RunAttempt = {
        ...attempt,
        ...(replayedAttachmentIds.size === 0
          ? {}
          : { replayedAttachmentIds: [...replayedAttachmentIds] }),
        ...(runningProviderThread.nativeThreadRef?.nativeId == null
          ? {}
          : { nativeThreadId: runningProviderThread.nativeThreadRef.nativeId }),
        status: "running",
        startedAt: now,
        startedModes: {
          runtimeMode: projection.thread.runtimeMode,
          interactionMode: projection.thread.interactionMode,
        },
      };
      const runningRootNode: OrchestrationV2ExecutionNode = {
        ...rootNode,
        status: "running",
        startedAt: now,
      };
      const events: Array<OrchestrationV2DomainEvent> = [
        {
          id: yield* idAllocator.allocate.event({
            threadId: projection.thread.id,
            providerSessionId,
          }),
          type: "provider-session.updated",
          threadId: projection.thread.id,
          driver: session.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: session.providerSession,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "provider-thread.updated",
          threadId: projection.thread.id,
          driver: session.driver,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningProviderThread,
        },
        ...(nativeForkTransfer === undefined ||
        portableForkFallback !== undefined ||
        runningProviderThread.nativeThreadRef === null
          ? []
          : [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "context-transfer.updated" as const,
                threadId: projection.thread.id,
                runId: run.id,
                driver: session.driver,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...nativeForkTransfer,
                  targetProviderInstanceId: run.providerInstanceId,
                  targetRunId: run.id,
                  status: "consumed" as const,
                  resolution: {
                    strategy: "native_fork" as const,
                    providerThreadRef: runningProviderThread.nativeThreadRef,
                  },
                  error: null,
                  updatedAt: now,
                  consumedAt: now,
                },
              },
            ]),
        ...(recoveryTurnItem === undefined
          ? []
          : [
              {
                id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                type: "turn-item.updated" as const,
                threadId: projection.thread.id,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: recoveryTurnItem,
              },
            ]),
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "run.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningRun,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "run-attempt.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningAttempt,
        },
        {
          id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
          type: "node.updated",
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: runningRootNode,
        },
      ];
      if (rewoundHandoff !== undefined) {
        const prior = yield* projectionStore.getTurnItem({
          threadId,
          itemId: idAllocator.derive.runSignalTurnItem({
            runId: rewoundHandoff.targetRunId,
            signal: `context-handoff:${rewoundHandoff.id}`,
          }),
        });
        if (prior?.type === "handoff") {
          const prompt = projection.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === message.id,
          );
          const items: OrchestrationV2TurnItem[] = [
            {
              ...prior,
              runId,
              nodeId: rootNode.id,
              providerThreadId: providerThread.id,
              toProviderThreadId: providerThread.id,
              toModel: run.modelSelection.model,
              ordinal: yield* turnItemPositions.allocate({
                threadId,
                turnItemId: prior.id,
                runId,
                runOrdinal: run.ordinal,
                placement: "run_start",
              }),
              updatedAt: now,
            },
          ];
          if (prompt?.type === "user_message" && prompt.modelSwitch !== undefined) {
            const { modelSwitch: _shownByHandoff, ...userItem } = prompt;
            items.push(userItem);
          }
          for (const item of items) {
            events.push({
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "turn-item.updated",
              threadId,
              runId,
              occurredAt: now,
              providerInstanceId: run.providerInstanceId,
              payload: item,
            });
          }
        }
      }
      const runningWrite = yield* eventSink.writeIfRunCurrent({
        threadId: projection.thread.id,
        runId: run.id,
        activeAttemptId: attempt.id,
        expectedStatus: "starting",
        events,
      });
      if (!runningWrite.committed) {
        return;
      }
      const { routableSubagents } = projection;
      const persistHandoff = Effect.fn("ProviderTurnStartService.persist")(function* (
        handoff: OrchestrationV2ContextHandoff,
      ) {
        const updatedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({
                threadId: projection.thread.id,
              }),
              type: "context-handoff.updated",
              threadId: projection.thread.id,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: updatedAt,
              payload: { ...handoff, updatedAt },
            },
          ],
        });
      });
      let inlineDeliveredHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff> = [];
      let promptDroppedOnTerminal = false;
      const inlineDeliveryLock = yield* Semaphore.make(1);
      // A turn recovered in a fresh native session delivers to that session instead.
      let deliveryTarget = {
        providerThread: runningProviderThread,
        budget,
        deliveredItemIds,
        retryHandoff,
      };
      const startWithHandoffs = Effect.fn("ProviderTurnStartService.startWithHandoffs")(
        function* (turnInput: Parameters<typeof session.startTurn>[0], compact = false) {
          const { providerThread: targetThread, retryHandoff: targetRetryHandoff } = deliveryTarget;
          const retryHandoffIds = new Set(targetRetryHandoff.map((handoff) => handoff.id));
          const contextBudget = yield* deliveryTarget.budget;
          let injectedBytes = 0;
          const injectHistory = session.injectHistory;
          const delivery = yield* deliverContextHandoffs({
            handoffs: [...effectiveHandoffs, ...targetRetryHandoff],
            deferInline: compact || nativeCommand,
            providerThread: targetThread,
            runId: run.id,
            budget: contextBudget,
            alreadyDeliveredItemIds: deliveryTarget.deliveredItemIds,
            ...(injectHistory === undefined
              ? {}
              : {
                  inject: (history: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
                    injectHistory({
                      providerThread: targetThread,
                      ...history,
                    }).pipe(
                      Effect.tap((accepted) =>
                        Effect.sync(() => {
                          if (accepted)
                            injectedBytes = historyCost(history.messages, history.context);
                        }),
                      ),
                    ),
                }),
            persist: persistHandoff,
          });
          if (!(yield* isCurrentAttemptInStatus("running"))) return;
          const start = compact ? (session.compactThread ?? session.startTurn) : session.startTurn;
          // Like history, the side chat context waits for a turn that sends a prompt.
          const sideChatContext =
            sideChatHandoff === undefined || compact || nativeCommand
              ? ""
              : sideChatHandoff.summaryText;
          // Record inline handoffs before startTurn so an immediate dropped terminal can restore them.
          inlineDeliveredHandoffs = [
            ...delivery.inlineHandoffs.map((handoff) =>
              retryHandoffIds.has(handoff.id)
                ? { ...handoff, status: "superseded" as const }
                : handoff,
            ),
            ...(sideChatContext === "" || sideChatHandoff === undefined ? [] : [sideChatHandoff]),
          ];
          const existingContext = [delivery.context, sideChatContext, restartNote]
            .filter((part) => part !== "")
            .join("\n\n");
          const reservedBytes =
            injectedBytes + historyCost([], withInlineContext(existingContext, "")) + 2;
          const sharedContextMaxBytes = Math.min(contextBudget, reservedBytes + 16_000);
          const mcp = Option.isNone(mcpSessions)
            ? undefined
            : yield* mcpSessions.value.read(projection.thread.id);
          const retrieval =
            mcp?.providerSessionId === providerSessionId &&
            mcp.capabilities?.has("orchestration") === true
              ? "conditional on an attached, permitted thread MCP session"
              : "unavailable: no confirmed thread MCP capability";
          const lastCompaction = projection.turnItems.findLast(
            (item) =>
              item.type === "compaction" &&
              item.providerThreadId === targetThread.id &&
              item.status === "completed",
          );
          const shared = Option.isNone(sharedContext)
            ? undefined
            : yield* sharedContext.value.prepareTurnContext({
                threadId: projection.thread.id,
                projectId: projection.thread.projectId,
                driver: session.driver,
                providerContext: `${providerSessionId}:${targetThread.id}:${targetThread.nativeThreadRef?.nativeId ?? "new"}:${lastCompaction?.id ?? "no-observed-reset"}`,
                turnKind: nativeCommand ? "native-command" : "ordinary",
                audience:
                  projection.thread.guestShare != null &&
                  Date.parse(projection.thread.guestShare.expiresAt) >
                    DateTime.toEpochMillis(yield* DateTime.now)
                    ? { kind: "guest-shared-thread", threadId: projection.thread.id }
                    : message.scheduledTaskId === undefined
                      ? { kind: "private-thread", threadId: projection.thread.id }
                      : {
                          kind: "webhook-task",
                          threadId: projection.thread.id,
                          scheduledTaskId: message.scheduledTaskId,
                        },
                branch: projection.thread.branch,
                explicitWorkScope: null,
                envelope: {
                  frame: (body) =>
                    `<cocode-shared-context-data>\nOn-demand retrieval: ${retrieval}.\nCoCode-managed compaction: ${session.compactThread === undefined ? "unavailable" : "native command available"}.\nObserved resets refresh at the next ordinary turn. Opaque native compaction remains unverified.\n${body}\n</cocode-shared-context-data>`,
                },
                maxBytes: sharedContextMaxBytes,
                reservedBytes,
              });
          if (!(yield* isCurrentAttemptInStatus("running"))) return;
          const proposedContext = [
            existingContext,
            !nativeCommand && shared?.kind === "deliver" ? shared.text : "",
          ]
            .filter((part) => part !== "")
            .join("\n\n");
          const fitsShared =
            !nativeCommand &&
            shared?.kind === "deliver" &&
            injectedBytes + utf8ByteLength(withInlineContext(proposedContext, "")) <=
              sharedContextMaxBytes;
          if (shared?.kind === "deliver" && !fitsShared && Option.isSome(sharedContext))
            yield* sharedContext.value.recordDelivery({
              kind: "budget-refused",
              deliveryId: shared.deliveryId,
            });
          const unavailableReason =
            shared?.kind === "unavailable"
              ? shared.reason
              : shared?.kind === "deliver" && !fitsShared
                ? "required-metadata-exceeds-budget"
                : undefined;
          if (unavailableReason !== undefined) {
            const updatedAt = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
                  type: "turn-item.updated",
                  threadId: projection.thread.id,
                  runId: run.id,
                  providerInstanceId: run.providerInstanceId,
                  occurredAt: updatedAt,
                  payload: {
                    type: "system_notice",
                    id: idAllocator.derive.runSignalTurnItem({
                      runId: run.id,
                      signal: "shared-context-unavailable",
                    }),
                    threadId: projection.thread.id,
                    runId: run.id,
                    nodeId: rootNode.id,
                    providerThreadId: targetThread.id,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal:
                      Math.max(
                        0,
                        ...projection.turnItems
                          .filter((item) => item.runId === run.id)
                          .map((item) => item.ordinal),
                      ) + 1,
                    status: "completed",
                    title: "Shared context unavailable",
                    message: `Shared context is unavailable: ${unavailableReason}. This turn has no shared brief.`,
                    startedAt: updatedAt,
                    completedAt: updatedAt,
                    updatedAt,
                  },
                },
              ],
            });
          }
          const context = fitsShared ? proposedContext : existingContext;
          if (
            !nativeCommand &&
            context !== "" &&
            injectedBytes + utf8ByteLength(withInlineContext(context, "")) > contextBudget
          )
            return yield* new ContextHandoffBudgetError();
          const { restartContinuationOfRunId: _resumedRunId, ...promptedInput } = turnInput;
          const startInput = noteContinuation ? promptedInput : turnInput;
          const { resume, message: turnMessage, ...nativeInput } = startInput;
          const prompted = context !== "" || resumeFellBack || attachments.length > 0;
          const promptText =
            resume && prompted && userText === "" ? "Continue where you left off." : userText;
          const text = nativeCommand ? userText : withInlineContext(context, promptText);
          const operation =
            resume && !prompted
              ? (session.resumeTurn?.({ ...nativeInput, messageId: turnMessage.messageId }) ??
                Effect.fail(
                  new ProviderAdapter.ProviderResumeUnsupportedError({
                    driver: session.driver,
                    providerThreadId: providerThread.id,
                  }),
                ))
              : start({
                  ...nativeInput,
                  message: { ...turnMessage, text, attachments },
                  ...(text === promptText
                    ? {}
                    : { inlineContextLength: text.length - promptText.length }),
                });
          yield* operation.pipe(
            // Clear pending handoff markers for refused prompts so the next turn retains the native session.
            Effect.tapError((error) =>
              refusedBeforePrompt(error) || nativeSessionLoadFailed(error)
                ? delivery.unsent.pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning("Failed to restore unsent context handoffs", {
                        runId: run.id,
                      }),
                    ),
                  )
                : Effect.void,
            ),
            Effect.tapError(() =>
              shared?.kind === "deliver" && Option.isSome(sharedContext)
                ? sharedContext.value
                    .recordDelivery({ kind: "send-refused", deliveryId: shared.deliveryId })
                    .pipe(
                      Effect.catchCause(() =>
                        Effect.logWarning("Failed to record refused shared context delivery", {
                          runId: run.id,
                        }),
                      ),
                    )
                : Effect.void,
            ),
          );
          // Serialize acceptance writes against dropped-terminal restoration so neither overwrites the other.
          yield* inlineDeliveryLock.withPermits(1)(
            Effect.gen(function* () {
              if (promptDroppedOnTerminal) return;
              // After provider acceptance, failed delivery bookkeeping must not stop live ingestion.
              const nativeThreadId = targetThread.nativeThreadRef?.nativeId;
              const deliveryRecords: ReadonlyArray<
                Effect.Effect<
                  void,
                  Effect.Error<typeof delivery.delivered> | SharedContext.SharedContextStoreError
                >
              > = [
                delivery.delivered,
                ...(Option.isNone(sharedContext)
                  ? []
                  : compact
                    ? [
                        sharedContext.value.recordDelivery({
                          kind: "provider-reset",
                          threadId: projection.thread.id,
                        }),
                      ]
                    : shared?.kind === "deliver" && fitsShared
                      ? [
                          sharedContext.value.recordDelivery({
                            kind: "sent",
                            deliveryId: shared.deliveryId,
                          }),
                        ]
                      : []),
                ...(sideChatContext === "" ||
                sideChatHandoff === undefined ||
                nativeThreadId == null
                  ? []
                  : [
                      persistHandoff({
                        ...sideChatHandoff,
                        toProviderThreadId: targetThread.id,
                        delivery: { nativeThreadId, status: "inline", runId: run.id, itemIds: [] },
                      }),
                    ]),
              ];
              yield* Effect.forEach(
                deliveryRecords,
                (record) =>
                  record.pipe(
                    Effect.catchCause(() =>
                      Effect.logWarning("Failed to record accepted context handoff delivery", {
                        runId: run.id,
                        deliveryStatus: "pending",
                      }),
                    ),
                  ),
                { discard: true },
              );
            }),
          );
        },
        Effect.mapError((cause) =>
          cause._tag === "ProviderAdapterTurnStartError"
            ? cause
            : new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: session.driver,
                threadId: projection.thread.id,
                providerThreadId: providerThread.id,
                runId: run.id,
                cause,
              }),
        ),
      );
      // The start, not the resume, found the native session gone (resume was skipped for a loaded
      // thread), and nothing was prompted. Recover as a failed resume does, within this run.
      const recoverLostNativeSession = Effect.fn(
        "ProviderTurnStartService.recoverLostNativeSession",
      )(
        function* (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          error: ProviderAdapter.ProviderAdapterV2Error,
        ) {
          if (
            resumeFellBack ||
            !nativeSessionLoadFailed(error) ||
            outcomeUnknown(error) ||
            !(yield* isCurrentAttemptInStatus("running")) ||
            (yield* hasPendingWork(runningProviderThread))
          )
            return undefined;
          yield* Effect.logWarning("Recovering provider context in a fresh native session", {
            driver: session.driver,
            providerThreadId: providerThread.id,
            runId,
            reason: "native_session_lost_on_start",
            errorTag: error._tag,
          });
          const replacement = yield* session.ensureThread({
            threadId: projection.thread.id,
            title: projection.thread.title,
            modelSelection: run.modelSelection,
            runtimePolicy: resolvedRuntimePolicy,
            providerSessionId,
            existingProviderThread: { ...providerThread, nativeThreadRef: null },
            forceNewNativeThread: true,
          });
          if (
            replacement.nativeThreadRef?.nativeId == null ||
            replacement.nativeThreadRef.nativeId === runningProviderThread.nativeThreadRef?.nativeId
          )
            return undefined;
          const freshContext = handoffContextForThread(replacement);
          const { nativeMetadata: _lostMetadata, ...running } = runningProviderThread;
          const recoveredThread: OrchestrationV2ProviderThread = {
            ...running,
            ...(replacement.nativeMetadata === undefined
              ? {}
              : { nativeMetadata: replacement.nativeMetadata }),
            nativeThreadRef: replacement.nativeThreadRef,
            nativeConversationHeadRef: replacement.nativeConversationHeadRef,
            contextUsage: freshContext.handoffUsage,
            updatedAt: yield* DateTime.now,
          };
          const { handoff, turnItem, events: recoveryEventList } = yield* recoveryRecords();
          const recoveryWrite = yield* eventSink.writeIfRunCurrent({
            threadId: projection.thread.id,
            runId: run.id,
            activeAttemptId: attempt.id,
            expectedStatus: "running",
            events: [
              ...recoveryEventList,
              ...(yield* Effect.forEach(
                [
                  ...(turnItem === undefined
                    ? []
                    : [
                        { type: "turn-item.updated", payload: turnItem } satisfies Pick<
                          OrchestrationV2DomainEvent,
                          "type" | "payload"
                        >,
                      ]),
                  { type: "provider-thread.updated" as const, payload: recoveredThread },
                  {
                    type: "run-attempt.updated" as const,
                    payload: {
                      ...runningAttempt,
                      nativeThreadId: replacement.nativeThreadRef.nativeId,
                    },
                  },
                ],
                (event) =>
                  Effect.map(
                    idAllocator.allocate.event({ threadId: projection.thread.id }),
                    (id): OrchestrationV2DomainEvent => ({
                      id,
                      threadId: projection.thread.id,
                      runId: run.id,
                      nodeId: rootNode.id,
                      driver: session.driver,
                      providerInstanceId: run.providerInstanceId,
                      occurredAt: recoveredThread.updatedAt,
                      ...event,
                    }),
                  ),
              )),
            ],
          });
          if (!recoveryWrite.committed) return undefined;
          resumeFellBack = true;
          effectiveHandoffs = withRecoveryHandoff(handoff);
          deliveryTarget = {
            providerThread: recoveredThread,
            budget: freshContext.budget,
            deliveredItemIds: freshContext.deliveredItemIds,
            retryHandoff: yield* prepareRetryHandoff(freshContext),
          };
          yield* startWithHandoffs({ ...turnInput, providerThread: recoveredThread });
          return recoveredThread;
        },
        Effect.mapError((cause) =>
          cause._tag === "ProviderAdapterTurnStartError"
            ? cause
            : new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: session.driver,
                threadId: projection.thread.id,
                providerThreadId: providerThread.id,
                runId: run.id,
                cause,
              }),
        ),
      );
      const deliverySession =
        !resumeUnknown &&
        (carriesPendingContext ||
          (resumeNative && (resumeFellBack || attachments.length > 0)) ||
          Option.isSome(sharedContext))
          ? makeDeliverySession(session, startWithHandoffs)
          : session;
      return runExecution.startRootRun({
        commandId: CommandId.make(`command:effect:provider-turn.start:${run.id}`),
        appThread: projection.thread,
        providerSessionId,
        session: deliverySession,
        run: runningRun,
        rootNode: runningRootNode,
        checkpointScope,
        providerThread: runningProviderThread,
        attempt: runningAttempt,
        attemptId: attempt.id,
        resume: resumeNative,
        wasPromptRefused: refusedBeforePrompt,
        baseline: providerSessions.holdForTurnStart(
          {
            providerSessionId,
            providerThreadId: runningProviderThread.id,
            runOrdinal: runningRun.ordinal,
          },
          baseline,
        ),
        recoverLostNativeSession,
        loadInheritedBackgroundTurnItems: runControls.loadInheritedBackgroundTurnItems,
        relatedThreadIds: routableSubagents.flatMap((subagent) =>
          subagent.childThreadId === null ? [] : [subagent.childThreadId],
        ),
        relatedProviderThreadIds: routableSubagents.flatMap((subagent) =>
          subagent.providerThreadId === null ? [] : [subagent.providerThreadId],
        ),
        providerTurnOrdinal: nextProviderTurnOrdinal(projection, providerThread.id, attempt.id),
        nativeThreadHasTurns:
          nativeInputRunIds.size > 0 ||
          (legacyInputRunIds.size > 0 &&
            sameNativeThread &&
            !acceptedAttempts.some((source) => source.nativeThreadId !== undefined)),
        readLatestProviderTurnOrdinal: runControls.readLatestProviderTurnOrdinal,
        shouldStartProviderTurn: runControls.shouldStartProviderTurn,
        shouldFinalizeRun: runControls.shouldFinalizeRun,
        hasUnpairedRunInterruptRequest: runControls.hasUnpairedRunInterruptRequest,
        loadRunInterruptReason: runControls.loadRunInterruptReason,
        hasWorkspaceMoved: runControls.hasWorkspaceMoved,
        loadDroppedInlineHandoffs: () =>
          inlineDeliveryLock.withPermits(1)(
            Effect.sync(() => {
              promptDroppedOnTerminal = true;
              return inlineDeliveredHandoffs;
            }),
          ),
        loadUnsettledWork: runControls.loadUnsettledWork,
        message: {
          messageId: message.id,
          text: userText,
          attachments,
          createdBy: message.createdBy,
          creationSource: message.creationSource,
          ...(message.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: message.scheduledTaskId }),
          ...(message.senderThreadId === undefined
            ? {}
            : { senderThreadId: message.senderThreadId }),
        },
        modelSelection: run.modelSelection,
        runtimePolicy: resolvedRuntimePolicy,
      });
    });

    const startWithWorkspaceLease: ProviderTurnStartServiceV2Shape["start"] = Effect.fn(
      "ProviderTurnStartService.start",
    )(
      function* (input) {
        let targetAttemptId = input.targetAttemptId;
        const providerTurn = yield* Effect.gen(function* () {
          const { thread, runs } = yield* projectionStore.getThreadRecords(
            input.threadId,
            ["runs"],
            {
              runIds: [input.runId],
            },
          );
          const run = runs.find((candidate) => candidate.id === input.runId);
          targetAttemptId ??= run?.activeAttemptId ?? undefined;
          const startInput = {
            ...input,
            ...(targetAttemptId === undefined ? {} : { targetAttemptId }),
          };
          const startSettled = start(startInput).pipe(
            Effect.filterOrElse(
              (started) => started !== CUT_TURN_SETTLED,
              () => start(startInput),
            ),
            Effect.filterOrElse(
              (started) => started !== CUT_TURN_SETTLED,
              () => start(startInput),
            ),
            Effect.map((started) => (started === CUT_TURN_SETTLED ? undefined : started)),
          );
          const cwd =
            thread.worktreePath ??
            (yield* projects
              .getById(thread.projectId, { includeDeleted: true })
              .pipe(Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot)));
          return yield* cwd === undefined
            ? startSettled
            : withTurnStartReservation(
                fileSystem,
                path,
                path.resolve(cwd),
                thread.worktreePath === null
                  ? startSettled
                  : withWorkspaceLease(path.resolve(thread.worktreePath), startSettled),
              );
        }).pipe(
          Effect.catchCauseIf(
            (cause) => input.willRetry !== true && !Cause.hasInterruptsOnly(cause),
            (cause) =>
              targetAttemptId === undefined
                ? Effect.failCause(cause)
                : failStartingRun({ ...input, targetAttemptId }),
          ),
        );
        if (providerTurn !== undefined && "worktreeSetup" in providerTurn) {
          yield* providerTurn.worktreeSetup;
        } else if (providerTurn !== undefined) {
          yield* providerTurn.pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                new ProviderTurnStartError({ runId: input.runId, phase: "execution", cause }),
            ),
          );
        }
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isProviderTurnStartError(cause)
              ? cause
              : new ProviderTurnStartError({ runId: input.runId, cause }),
          ),
        ),
    );

    return ProviderTurnStartServiceV2.of({
      failStartingRun,
      start: startWithWorkspaceLease,
    });
  }),
);
