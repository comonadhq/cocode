import { SharedContextAccount, SharedContextLocal } from "@cocode/client-runtime/relay";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";
import { runtime } from "../lib/runtime";
import { connectionAtomRuntime } from "../connection/runtime";

const pendingBatchStore =
  typeof window !== "undefined"
    ? SharedContextAccount.createWebStoragePendingBatchStore(window.localStorage)
    : undefined;

export const sharedContextAccount: SharedContextAccount.SharedContextAccountManager =
  SharedContextAccount.createSharedContextAccountManager(
    Atom.runtime(Layer.effectContext(runtime.contextEffect)),
    pendingBatchStore === undefined ? undefined : { pendingBatchStore },
  );
export const sharedContextLocal = SharedContextLocal.createCommands(connectionAtomRuntime);
