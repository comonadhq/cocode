import { SharedContextAccount, SharedContextLocal } from "@cocode/client-runtime/relay";
import { Atom } from "effect/reactivity";
import * as Runtime from "../../lib/runtime";
import { connectionAtomRuntime } from "../../connection/runtime";

export const sharedContextAccount: SharedContextAccount.SharedContextAccountManager =
  SharedContextAccount.createSharedContextAccountManager(Atom.runtime(Runtime.layer));
export const sharedContextLocal = SharedContextLocal.createCommands(connectionAtomRuntime);
