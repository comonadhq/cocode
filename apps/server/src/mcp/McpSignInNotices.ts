import { CommandId } from "@cocode/contracts";
import * as IdAllocator from "@cocode/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { McpThreadCaller } from "./McpInvocationContext.ts";

export class McpSignInNotices extends Context.Service<
  McpSignInNotices,
  { readonly announce: (caller: McpThreadCaller, server: string) => Effect.Effect<void> }
>()("cocode/mcp/McpSignInNotices") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const announce = Effect.fn("McpSignInNotices.announce")(
    function* ({ threadId, providerInstanceId }: McpThreadCaller, server: string) {
      const records = yield* projections.getThreadRecords(threadId, ["runs"]);
      const run = records.runs.findLast(
        (candidate) =>
          (candidate.status === "running" || candidate.status === "waiting") &&
          candidate.providerInstanceId === providerInstanceId &&
          candidate.providerThreadId !== null,
      );
      if (run === undefined) return;
      const now = yield* DateTime.now;
      const commandId = CommandId.make(`command:mcp-gateway:sign-in:${run.id}:${server}`);
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId, commandId }),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({
                runId: run.id,
                signal: `mcp-gateway-sign-in:${server}`,
              }),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: `MCP server ${server} needs a sign-in`,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message: `Sign in to ${server} in CoCode to restore access for the agent.`,
              mcpSignIn: { server },
            },
          },
        ],
      });
    },
    (effect, { threadId }, server) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("mcp-gateway.sign-in-notice-failed", {
            threadId,
            server,
            cause: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
          }),
        ),
      ),
  );
  return McpSignInNotices.of({ announce });
});

export const layer = Layer.effect(McpSignInNotices, make);
