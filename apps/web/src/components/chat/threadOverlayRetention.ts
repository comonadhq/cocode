import { parseScopedThreadKey, scopedThreadKey } from "@cocode/client-runtime/environment";

import type { ScopedThreadRef } from "@cocode/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { isThreadPoppedOut } from "../../threadPopoutStore";

type Retainer = (shown: (threadKey: string) => boolean) => void;
const retainers: Retainer[] = [];
const chatRetainers: Retainer[] = [];

export function registerThreadOverlay(retain: Retainer) {
  retainers.push(retain);
}

export function registerChatOverlay(retain: Retainer) {
  registerThreadOverlay(retain);
  chatRetainers.push(retain);
}

export function dismissChatOverlays(threadKey: string) {
  for (const retain of chatRetainers) retain((key) => key !== threadKey);
}

export function retainThreadOverlaysForThread(threadKey: string | null): void {
  const shown = (candidate: string) => {
    if (candidate === threadKey) return true;
    const threadRef = parseScopedThreadKey(candidate);
    return threadRef !== null && isThreadPoppedOut(threadRef);
  };
  for (const retain of retainers) retain(shown);
}

export function createThreadDialog(label: string) {
  type Request = { readonly id: number; readonly threadRef: ScopedThreadRef };
  const atom = Atom.make<Request | null>(null).pipe(Atom.keepAlive, Atom.withLabel(label));
  let id = 0;
  function open(threadRef: ScopedThreadRef) {
    appAtomRegistry.set(atom, { id: ++id, threadRef });
  }
  function close(request: Request) {
    if (appAtomRegistry.get(atom) === request) appAtomRegistry.set(atom, null);
  }
  registerThreadOverlay((shown) => {
    const request = appAtomRegistry.get(atom);
    if (request && !shown(scopedThreadKey(request.threadRef))) close(request);
  });
  return { atom, open, close };
}
