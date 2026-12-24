import { SharedContextAccount, SharedContextLocal } from "@cocode/client-runtime/relay";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import * as SecureStore from "expo-secure-store";
import * as Runtime from "../../lib/runtime";
import { connectionAtomRuntime } from "../../connection/runtime";

class MobilePendingBatchStoreError extends Schema.TaggedError<MobilePendingBatchStoreError>()(
  "MobilePendingBatchStoreError",
  {
    operation: Schema.Literals(["load", "save", "delete"]),
    cause: Schema.Defect(),
  },
) {}

const EMPTY_PENDING_BATCHES: ReadonlyArray<SharedContextAccount.PendingBatchEntry> = [];

const PendingBatchEntriesJson = Schema.fromJsonString(
  Schema.Array(SharedContextAccount.PendingBatchEntry),
);
const decodePendingBatches = Schema.decodeUnknownEffect(PendingBatchEntriesJson);
const encodePendingBatches = Schema.encodeEffect(PendingBatchEntriesJson);
const textEncoder = new TextEncoder();

const encodeKeyPart = (value: string): string => Hex.encode(textEncoder.encode(value));

const pendingBatchKey = (accountId: string, relayOrigin: string): string =>
  `cocode.sc.pending-batch.${encodeKeyPart(accountId)}.${encodeKeyPart(relayOrigin)}`;

const mobilePendingBatchStore: SharedContextAccount.PendingBatchStore = {
  load: (accountId, relayOrigin) =>
    Effect.tryPromise({
      try: () => SecureStore.getItemAsync(pendingBatchKey(accountId, relayOrigin)),
      catch: (cause) => new MobilePendingBatchStoreError({ operation: "load", cause }),
    }).pipe(
      Effect.flatMap((raw) =>
        raw === null
          ? Effect.succeed(EMPTY_PENDING_BATCHES)
          : decodePendingBatches(raw).pipe(
              Effect.map((entries) =>
                entries.filter(
                  (entry) => entry.accountId === accountId && entry.relayOrigin === relayOrigin,
                ),
              ),
            ),
      ),
      Effect.tapError((error) =>
        Effect.logWarning("[shared-context] pending batch storage load failed", error),
      ),
      Effect.orElseSucceed(() => EMPTY_PENDING_BATCHES),
    ),
  save: (accountId, relayOrigin, entries) => {
    const key = pendingBatchKey(accountId, relayOrigin);
    const scoped = entries.filter(
      (entry) => entry.accountId === accountId && entry.relayOrigin === relayOrigin,
    );
    if (scoped.length === 0) {
      return Effect.tryPromise({
        try: () => SecureStore.deleteItemAsync(key),
        catch: (cause) => new MobilePendingBatchStoreError({ operation: "delete", cause }),
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("[shared-context] pending batch storage delete failed", error),
        ),
        Effect.ignore,
      );
    }
    return encodePendingBatches(scoped).pipe(
      Effect.flatMap((encoded) =>
        Effect.tryPromise({
          try: () => SecureStore.setItemAsync(key, encoded),
          catch: (cause) => new MobilePendingBatchStoreError({ operation: "save", cause }),
        }),
      ),
      Effect.tapError((error) =>
        Effect.logWarning("[shared-context] pending batch storage save failed", error),
      ),
      Effect.ignore,
    );
  },
};

export const sharedContextAccount: SharedContextAccount.SharedContextAccountManager =
  SharedContextAccount.createSharedContextAccountManager(Atom.runtime(Runtime.layer), {
    pendingBatchStore: mobilePendingBatchStore,
  });
export const sharedContextLocal = SharedContextLocal.createCommands(connectionAtomRuntime);
