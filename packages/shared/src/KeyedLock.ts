import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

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
  const locks = yield* Ref.make<ReadonlyMap<Key, LockEntry>>(new Map());

  const acquire = (key: Key) =>
    Effect.flatMap(Semaphore.make(1), (candidate) =>
      Ref.modify(locks, (current) => {
        const existing = current.get(key);
        const semaphore = existing?.semaphore ?? candidate;
        const next = new Map(current);
        next.set(key, { semaphore, users: (existing?.users ?? 0) + 1 });
        return [semaphore, next] as const;
      }),
    );

  const release = (key: Key) =>
    Ref.update(locks, (current) => {
      const existing = current.get(key);
      if (existing === undefined) return current;
      const next = new Map(current);
      if (existing.users === 1) {
        next.delete(key);
      } else {
        next.set(key, { ...existing, users: existing.users - 1 });
      }
      return next;
    });

  return {
    withLock: (key, effect) =>
      Effect.acquireUseRelease(
        acquire(key),
        (semaphore) => semaphore.withPermit(effect),
        () => release(key),
      ),
    activeKeys: Effect.map(Ref.get(locks), (current) => Array.from(current.keys())),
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
  return {
    run: (key, effect) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(slots.take(1));
          let released = false;
          const release = Effect.suspend(() => {
            if (released) return Effect.void;
            released = true;
            return Effect.asVoid(slots.release(1));
          });
          const worker = Effect.interruptible(lock.withLock(key, effect)).pipe(
            Effect.ensuring(release),
          );
          const fiber = yield* FiberSet.run(fibers, worker, { startImmediately: true });
          if (fiber.pollUnsafe() !== undefined) yield* release;
        }),
      ),
  } satisfies KeyedRunner<Key>;
});
