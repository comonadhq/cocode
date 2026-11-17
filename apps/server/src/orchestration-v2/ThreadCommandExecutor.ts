import type { ThreadId } from "@cocode/contracts";
import * as KeyedLock from "@cocode/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly withAttachmentLocks: <A, E, R>(
      ids: ReadonlyArray<string>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("cocode/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const threads = yield* KeyedLock.make<ThreadId>();
  const deletion = yield* Semaphore.make(1);
  const attachments = yield* KeyedLock.make<string>();
  return ThreadCommandExecutor.of({
    ...threads,
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
    withAttachmentLocks: Effect.fn("ThreadCommandExecutor.withAttachmentLocks")(function* <A, E, R>(
      ids: ReadonlyArray<string>,
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* Array.from(new Set(ids))
        .sort()
        .reduceRight((locked, id) => attachments.withLock(id, locked), effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
