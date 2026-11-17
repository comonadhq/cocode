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
  }
>()("cocode/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const threads = yield* KeyedLock.make<ThreadId>();
  const deletion = yield* Semaphore.make(1);
  return ThreadCommandExecutor.of({
    ...threads,
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
