import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { environmentSession } from "./session";

export const browserTraceGzipAtom = Atom.make((get) => {
  const id = get(primaryEnvironmentIdAtom);
  if (id === null) return false;
  const connection = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
  return (
    connection?.phase === "connected" &&
    get(environmentSession.initialConfigValueAtom(id))?.observability.browserTraceUpload?.gzip ===
      true
  );
}).pipe(Atom.withLabel("web-browser-trace-gzip"));
