import { SharedContextPage } from "@cocode/client-runtime/relay";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { appAtomRegistry } from "../../../rpc/atomRegistry";

export const sharedContextFocusTickAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("shared-context:focus-tick"),
);

export function currentSharedContextSessionKey(
  registry: AtomRegistry.AtomRegistry = appAtomRegistry,
): string | null {
  const account = registry.get(sharedContextAccount.accountAtom);
  return account.kind === "signed-out" ? null : account.sessionKey;
}

export function requestSharedContextFocus(
  focus: SharedContextPage.SectionFocus,
  registry: AtomRegistry.AtomRegistry = appAtomRegistry,
): void {
  SharedContextPage.requestFocus(focus);
  registry.set(sharedContextFocusTickAtom, registry.get(sharedContextFocusTickAtom) + 1);
}
