import { CommandId, RuntimeRequestId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2RuntimeRequest } from "@cocode/contracts/orchestrationV2";
import type { AskQuestionsInput, QuestionnaireResult } from "@cocode/contracts/questionnaireMcp";
import {
  questionRoundRequestQuestions,
  validateQuestionRoundSubmission,
} from "@cocode/shared/questionRound";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

export class QuestionnaireError extends Schema.TaggedError<QuestionnaireError>()(
  "QuestionnaireError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["open", "wait", "close", "answer"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} the questionnaire for this agent.`;
  }
}

const isQuestionnaireError = Schema.is(QuestionnaireError);

export interface QuestionnaireCancellation {
  readonly awaitCancellation: Effect.Effect<void>;
  readonly retain: Effect.Effect<boolean>;
  readonly finish: Effect.Effect<void>;
}

export class QuestionnaireService extends Context.Service<
  QuestionnaireService,
  {
    readonly ask: (
      caller: Parameters<
        ProviderSessionManager.ProviderSessionManagerV2["Service"]["acquireMcpCaller"]
      >[0],
      input: AskQuestionsInput,
      cancellation?: QuestionnaireCancellation,
    ) => Effect.Effect<QuestionnaireResult, QuestionnaireError>;
  }
>()("cocode/orchestration-v2/QuestionnaireService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const events = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const monitors = yield* FiberSet.make<void, never>();

  const close = Effect.fn("QuestionnaireService.close")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    outcome: "expired" | "interrupted",
  ) {
    yield* orchestrator
      .dispatch({
        type: "questionnaire.close",
        commandId: CommandId.make(`${requestId}:${outcome}`),
        threadId,
        requestId,
        outcome,
      })
      .pipe(
        Effect.mapError((cause) => new QuestionnaireError({ threadId, operation: "close", cause })),
      );
    const request = yield* projections
      .getRuntimeRequest(threadId, requestId)
      .pipe(
        Effect.mapError((cause) => new QuestionnaireError({ threadId, operation: "wait", cause })),
      );
    if (request === undefined || request.status === "pending") {
      return yield* new QuestionnaireError({ threadId, operation: "wait" });
    }
    return request;
  });

  const ask = Effect.fn("QuestionnaireService.ask")(function* (
    caller: Parameters<QuestionnaireService["Service"]["ask"]>[0],
    input: AskQuestionsInput,
    cancellation?: QuestionnaireCancellation,
  ) {
    const questions = questionRoundRequestQuestions(input.questions);
    const defaults = input.defaults ?? [];
    const terminalResult = (
      request: OrchestrationV2RuntimeRequest,
    ): Effect.Effect<QuestionnaireResult, QuestionnaireError> => {
      if (
        request.status === "resolved" &&
        request.decision !== "cancel" &&
        request.decision !== "decline"
      ) {
        const submission = request.questionnaireAnswer;
        if (submission === undefined)
          return Effect.fail(
            new QuestionnaireError({ threadId: caller.threadId, operation: "answer" }),
          );
        const validated = validateQuestionRoundSubmission(questions, defaults, submission);
        return validated.kind === "invalid"
          ? Effect.fail(new QuestionnaireError({ threadId: caller.threadId, operation: "answer" }))
          : Effect.succeed({
              status: "answered",
              requestId: request.id,
              answers: validated.answers,
              acceptedDefaults: validated.acceptedDefaults,
            });
      }
      return Effect.succeed({
        status:
          request.status === "expired"
            ? "expired"
            : request.status === "resolved"
              ? "cancelled"
              : "interrupted",
        requestId: request.id,
        reason:
          request.responseCapability.type === "not_resumable"
            ? request.responseCapability.reason
            : "The user cancelled the questionnaire. No options or defaults were accepted.",
      });
    };

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (cancellation !== undefined && !(yield* cancellation.retain)) {
          return yield* new QuestionnaireError({ threadId: caller.threadId, operation: "open" });
        }
        const reply = yield* Deferred.make<QuestionnaireResult, QuestionnaireError>();
        const opened = yield* Effect.scoped(
          Effect.gen(function* () {
            const owner = yield* manager.acquireMcpCaller(caller);
            const requestId = yield* ids.allocate.runtimeRequest({ driver: owner.driver });
            const control = yield* projections.getRunningTurnContext(caller.threadId);
            const ownsTurn = control.providerThread?.providerSessionId === owner.providerSessionId;
            const created = yield* orchestrator.dispatch({
              type: "questionnaire.open",
              commandId: CommandId.make(`${requestId}:open`),
              threadId: caller.threadId,
              requestId,
              nodeId: ids.derive.approvalNode({ requestId }),
              turnItemId: ids.derive.approvalTurnItem({ requestId }),
              providerSessionId: owner.providerSessionId,
              runId: ownsTurn ? (control.run?.id ?? null) : null,
              providerThreadId: ownsTurn ? (control.providerThread?.id ?? null) : null,
              providerTurnId: ownsTurn ? (control.providerTurn?.id ?? null) : null,
              questions,
              defaults,
            });
            return { requestId, sequence: created.sequence };
          }),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new QuestionnaireError({ threadId: caller.threadId, operation: "open", cause }),
          ),
          Effect.onError(() => cancellation?.finish ?? Effect.void),
        );

        const wait = events
          .stream({
            threadId: caller.threadId,
            afterSequence: opened.sequence,
            eventType: "runtime-request.updated",
          })
          .pipe(
            Stream.map((stored) => stored.event),
            Stream.filter((event) => event.type === "runtime-request.updated"),
            Stream.filter(
              (event) =>
                event.payload.id === opened.requestId && event.payload.status !== "pending",
            ),
            Stream.map((event) => event.payload),
            Stream.runHead,
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () =>
                  Effect.fail(
                    new QuestionnaireError({ threadId: caller.threadId, operation: "wait" }),
                  ),
              }),
            ),
            Effect.mapError((cause) =>
              isQuestionnaireError(cause)
                ? cause
                : new QuestionnaireError({ threadId: caller.threadId, operation: "wait", cause }),
            ),
            Effect.timeoutOption(input.timeoutMs ?? 10 * 60 * 1_000),
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () => close(caller.threadId, opened.requestId, "expired"),
              }),
            ),
          );
        const terminal =
          cancellation === undefined
            ? wait
            : Effect.raceFirst(
                wait,
                cancellation.awaitCancellation.pipe(
                  Effect.andThen(close(caller.threadId, opened.requestId, "interrupted")),
                ),
              );
        const monitor = terminal.pipe(
          Effect.flatMap(terminalResult),
          Effect.ensuring(cancellation?.finish ?? Effect.void),
          Deferred.into(reply),
          Effect.asVoid,
        );
        yield* FiberSet.run(monitors, restore(monitor));
        return yield* restore(Deferred.await(reply)).pipe(
          Effect.onInterrupt(() =>
            cancellation === undefined
              ? close(caller.threadId, opened.requestId, "interrupted").pipe(
                  Effect.asVoid,
                  Effect.catchTags({
                    QuestionnaireError: () =>
                      Effect.logError(
                        "Could not close the explicitly cancelled questionnaire.",
                      ).pipe(
                        Effect.annotateLogs({
                          threadId: caller.threadId,
                          requestId: opened.requestId,
                        }),
                      ),
                  }),
                )
              : Effect.void,
          ),
        );
      }),
    );
  });
  return QuestionnaireService.of({ ask });
});

export const layer = Layer.effect(QuestionnaireService, make);
