import * as Effect from "effect/Effect";
import type { AccountRevision, DayDreamRunId } from "@cocode/contracts/sharedContext";

import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as DistillRunner from "./DistillRunner.ts";
import type { SharedContextStoreError } from "./SharedContext.ts";
import * as SharedContextRelayClient from "./SharedContextRelayClient.ts";
import * as SharedContextStore from "./SharedContextStore.ts";

export type CaptureStep =
  | { readonly kind: "captured"; readonly throughSequence: number; readonly units: number }
  | { readonly kind: "idle" };

export type SyncStep =
  | { readonly kind: "applied"; readonly through: AccountRevision; readonly caughtUp: boolean }
  | { readonly kind: "snapshot-page"; readonly refs: number; readonly done: boolean }
  | { readonly kind: "held"; readonly reason: string }
  | { readonly kind: "relay-unreachable" }
  | { readonly kind: "idle" };

export type UploadStep =
  | { readonly kind: "published"; readonly items: number }
  | { readonly kind: "held"; readonly reason: string }
  | { readonly kind: "idle" };

export type RoutineStep =
  | { readonly kind: "published"; readonly runId: DayDreamRunId }
  | { readonly kind: "fenced"; readonly runId: DayDreamRunId }
  | { readonly kind: "ineligible"; readonly reason: string }
  | { readonly kind: "idle" };

const todo = (operation: string) =>
  Effect.die(new Error(`SharedContextWorkers.${operation} is not implemented`));

export const captureOnce: Effect.Effect<
  CaptureStep,
  SharedContextStoreError | EventStore.EventStoreV2Error,
  SharedContextStore.SharedContextStore | EventStore.EventStoreV2
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  yield* EventStore.EventStoreV2;
  yield* store.captureCursor;
  return yield* todo("captureOnce");
}).pipe(Effect.withSpan("SharedContextWorkers.captureOnce"));

export const syncOnce: Effect.Effect<
  SyncStep,
  SharedContextStoreError,
  SharedContextStore.SharedContextStore | SharedContextRelayClient.SharedContextRelayClient
> = Effect.gen(function* () {
  yield* SharedContextStore.SharedContextStore;
  yield* SharedContextRelayClient.SharedContextRelayClient;
  return yield* todo("syncOnce");
}).pipe(Effect.withSpan("SharedContextWorkers.syncOnce"));

export const uploadOnce: Effect.Effect<
  UploadStep,
  SharedContextStoreError,
  SharedContextStore.SharedContextStore | SharedContextRelayClient.SharedContextRelayClient
> = Effect.gen(function* () {
  yield* SharedContextStore.SharedContextStore;
  yield* SharedContextRelayClient.SharedContextRelayClient;
  return yield* todo("uploadOnce");
}).pipe(Effect.withSpan("SharedContextWorkers.uploadOnce"));

export const routineOnce: Effect.Effect<
  RoutineStep,
  SharedContextStoreError,
  | SharedContextStore.SharedContextStore
  | SharedContextRelayClient.SharedContextRelayClient
  | DistillRunner.DistillRunner
> = Effect.gen(function* () {
  yield* SharedContextStore.SharedContextStore;
  yield* SharedContextRelayClient.SharedContextRelayClient;
  yield* DistillRunner.DistillRunner;
  return yield* todo("routineOnce");
}).pipe(Effect.withSpan("SharedContextWorkers.routineOnce"));
