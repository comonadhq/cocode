import { SharedContextAccountCache } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

export function createEnvironmentSetAtomFamily<A>(
  build: (environmentIds: ReadonlyArray<EnvironmentId>) => Atom.Atom<A>,
): (environmentIds: ReadonlyArray<EnvironmentId>) => Atom.Atom<A> {
  const byKey = Atom.family((key: SharedContextAccountCache.EnvironmentSetKey) =>
    build(SharedContextAccountCache.parseEnvironmentSetKey(key)),
  );
  return (environmentIds) => byKey(SharedContextAccountCache.environmentSetKey(environmentIds));
}
