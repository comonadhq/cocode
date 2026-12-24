import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { Quiescence } from "./Quiescence.ts";

export interface KeyedLock<Key> {
  readonly withLock: <A, E, R>(key: Key, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly activeKeys: Effect.Effect<ReadonlyArray<Key>>;
}

interface LockEntry {
  readonly semaphore: Semaphore.Semaphore;
  readonly users: number;
}

/**
 * Not reentrant: taking a key while already holding it deadlocks.
 */
export const make = Effect.fn("KeyedLock.make")(function* <Key>(): Effect.fn.Return<
  KeyedLock<Key>
> {
  const locks = yield* Effect.sync(() => new Map<Key, LockEntry>());

  const acquire = (key: Key) =>
    Effect.flatMap(Semaphore.make(1), (candidate) =>
      Effect.sync(() => {
        const existing = locks.get(key);
        const semaphore = existing?.semaphore ?? candidate;
        locks.set(key, { semaphore, users: (existing?.users ?? 0) + 1 });
        return semaphore;
      }),
    );

  const release = (key: Key) =>
    Effect.sync(() => {
      const existing = locks.get(key);
      if (existing === undefined) return;
      if (existing.users === 1) {
        locks.delete(key);
      } else {
        locks.set(key, { ...existing, users: existing.users - 1 });
      }
    });

  return {
    withLock: (key, effect) =>
      Effect.acquireUseRelease(
        acquire(key),
        (semaphore) => semaphore.withPermit(effect),
        () => release(key),
      ),
    activeKeys: Effect.sync(() => Array.from(locks.keys())),
  } satisfies KeyedLock<Key>;
});

interface KeyedRunner<Key> {
  readonly run: <R>(
    key: Key,
    effect: Effect.Effect<void, never, R>,
  ) => Effect.Effect<void, never, R>;
}

export const makeRunner = Effect.fn("KeyedLock.makeRunner")(function* <Key>(
  capacity = 64,
): Effect.fn.Return<KeyedRunner<Key>, never, Scope.Scope> {
  const slots = yield* Semaphore.make(
    Number.isSafeInteger(capacity) && capacity > 0 ? capacity : 64,
  );
  const lock = yield* make<Key>();
  const fibers = yield* FiberSet.make<void>();
  const quiescence = yield* Quiescence;
  return {
    run: (key, effect) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const handOff = quiescence.enqueue();
          yield* restore(slots.take(1)).pipe(Effect.onInterrupt(() => Effect.sync(handOff)));
          let released = false;
          const release = Effect.suspend(() => {
            if (released) return Effect.void;
            released = true;
            return Effect.asVoid(slots.release(1));
          });
          const worker = quiescence
            .busy(
              Effect.sync(handOff).pipe(
                Effect.andThen(Effect.interruptible(lock.withLock(key, effect))),
              ),
            )
            .pipe(Effect.ensuring(release));
          const fiber = yield* FiberSet.run(fibers, worker, { startImmediately: true });
          if (fiber.pollUnsafe() !== undefined) {
            handOff();
            yield* release;
          }
        }),
      ),
  } satisfies KeyedRunner<Key>;
});
