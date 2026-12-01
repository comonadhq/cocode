import * as Effect from "effect/Effect";

import * as SharedContext from "../../../sharedContext/SharedContext.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { SharedContextToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SharedContextToolkit, {
  cocode_shared_context_retrieve: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext;
      const service = yield* SharedContext.SharedContext;
      return yield* service.retrieve(scope, input.query).pipe(Effect.mapError(unavailable));
    }),
  ),
  cocode_shared_context_propose: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext;
      const service = yield* SharedContext.SharedContext;
      return yield* service.propose(scope, input.command).pipe(Effect.mapError(unavailable));
    }),
  ),
});
