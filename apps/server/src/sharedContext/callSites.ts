import * as Effect from "effect/Effect";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@cocode/contracts";
import type { UserControlCommand } from "@cocode/contracts/sharedContext";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { withInlineContext } from "../orchestration-v2/ContextHandoffDelivery.ts";
import * as SharedContext from "./SharedContext.ts";

export const composeTurnInput = Effect.fn("sharedContext.composeTurnInput")(function* (
  request: SharedContext.TurnContextRequest,
  userText: string,
) {
  const sharedContext = yield* SharedContext.SharedContext;
  const decision = yield* sharedContext.prepareTurnContext(request);
  switch (decision.kind) {
    case "deliver":
      return {
        text: withInlineContext(decision.text, userText),
        deliveryId: decision.deliveryId,
        visibleNotice: null,
      };
    case "unavailable":
      return { text: userText, deliveryId: null, visibleNotice: decision.reason };
    case "defer":
    case "none":
      return { text: userText, deliveryId: null, visibleNotice: null };
    default: {
      const unhandled: never = decision;
      return unhandled;
    }
  }
});

export const confirmTurnInputSent = (deliveryId: SharedContext.DeliveryId) =>
  Effect.flatMap(SharedContext.SharedContext, (sharedContext) =>
    sharedContext.recordDelivery({ kind: "sent", deliveryId }),
  );

export const sharedContextSearchTool = Effect.fn("mcp.sharedContextSearch")(function* (
  scope: McpInvocationScope,
  input: { readonly text: string; readonly limit: number },
) {
  const sharedContext = yield* SharedContext.SharedContext;
  return yield* sharedContext.retrieve(scope, {
    kind: "search",
    text: input.text,
    limit: input.limit,
  });
});

export const sharedContextProposeTool = Effect.fn("mcp.sharedContextPropose")(function* (
  scope: McpInvocationScope,
  command: UserControlCommand,
) {
  const sharedContext = yield* SharedContext.SharedContext;
  return yield* sharedContext.propose(scope, command);
});

export const SHARED_CONTEXT_RPC_SCOPES = {
  status: AuthOrchestrationReadScope,
  previewImport: AuthFilesystemReadScope,
  removeHeldPartition: AuthSettingsWriteScope,
} as const satisfies Record<keyof SharedContextRpcHandlers, AuthEnvironmentScope>;

export interface SharedContextRpcHandlers {
  readonly status: SharedContext.SharedContext["Service"]["status"];
  readonly previewImport: SharedContext.SharedContext["Service"]["previewImport"];
  readonly removeHeldPartition: SharedContext.SharedContext["Service"]["removeHeldPartition"];
}

export const sharedContextRpcHandlers = Effect.map(
  SharedContext.SharedContext,
  (sharedContext): SharedContextRpcHandlers => ({
    status: sharedContext.status,
    previewImport: sharedContext.previewImport,
    removeHeldPartition: sharedContext.removeHeldPartition,
  }),
);

export const discloseLocalDeletion = (
  target:
    | { readonly kind: "thread"; readonly threadId: ThreadId }
    | { readonly kind: "project"; readonly projectId: ProjectId },
) =>
  Effect.flatMap(SharedContext.SharedContext, (sharedContext) =>
    sharedContext.localDeletionEffect(target),
  );
