import { SharedContextPage } from "@cocode/client-runtime/relay";
import { Atom, type AtomRegistry } from "effect/reactivity";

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
