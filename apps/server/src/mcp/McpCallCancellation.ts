import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type * as McpSchema from "effect/ai/McpSchema";

import type { QuestionnaireCancellation } from "../orchestration-v2/QuestionnaireService.ts";

interface CallIdentity {
  readonly namespace: string;
  readonly sessionId: string;
  readonly requestId: McpSchema.RequestId;
}

export class McpCallCancellation extends Context.Service<
  McpCallCancellation,
  {
    readonly register: (
      identity: CallIdentity,
    ) => Effect.Effect<Option.Option<QuestionnaireCancellation>, never, Scope.Scope>;
    readonly cancel: (identity: CallIdentity) => Effect.Effect<void>;
  }
>()("cocode/mcp/McpCallCancellation") {}

const make = Effect.gen(function* () {
  const calls = yield* Ref.make(
    new Map<
      string,
      {
        readonly cancelled: Deferred.Deferred<void>;
        readonly retained: boolean;
      }
    >(),
  );
  const keyFor = (identity: CallIdentity) =>
    JSON.stringify([identity.namespace, identity.sessionId, identity.requestId]);
  const register = Effect.fn("McpCallCancellation.register")(function* (identity: CallIdentity) {
    const key = keyFor(identity);
    const cancelled = yield* Deferred.make<void>();
    const inserted = yield* Ref.modify(calls, (current) => {
      if (current.has(key)) return [false, current] as const;
      return [true, new Map(current).set(key, { cancelled, retained: false })] as const;
    });
    if (!inserted) return Option.none<QuestionnaireCancellation>();
    const finish = Ref.update(calls, (current) => {
      if (current.get(key)?.cancelled !== cancelled) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    yield* Effect.addFinalizer(() =>
      Ref.update(calls, (current) => {
        const entry = current.get(key);
        if (entry?.cancelled !== cancelled || entry.retained) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      }),
    );
    return Option.some({
      awaitCancellation: Deferred.await(cancelled),
      retain: Ref.modify(calls, (current) => {
        if (current.get(key)?.cancelled !== cancelled) return [false, current] as const;
        return [true, new Map(current).set(key, { cancelled, retained: true })] as const;
      }),
      finish,
    } satisfies QuestionnaireCancellation);
  }, Effect.uninterruptible);
  const cancel = Effect.fn("McpCallCancellation.cancel")(function* (identity: CallIdentity) {
    const entry = (yield* Ref.get(calls)).get(keyFor(identity));
    if (entry !== undefined) yield* Deferred.succeed(entry.cancelled, undefined);
  });
  return McpCallCancellation.of({ register, cancel });
});

export const layer = Layer.effect(McpCallCancellation, make);
