import { PositiveInt, TrimmedNonEmptyString } from "@cocode/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@cocode/contracts/orchestratorMcp";
import {
  AccountRevision,
  AgentProposalCommand,
  RecordRef,
  SourceUnitId,
  UnitRange,
  ControlRequestId,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ProviderSessionManager from "../../../orchestration-v2/ProviderSessionManager.ts";
import * as SharedContext from "../../../sharedContext/SharedContext.ts";
import * as McpInvocation from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

export const RetrievalQuery = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("search"),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
    limit: PositiveInt.check(Schema.isLessThanOrEqualTo(20)),
  }),
  Schema.Struct({ kind: Schema.Literal("record"), ref: RecordRef }),
  Schema.Struct({
    kind: Schema.Literal("source"),
    sourceUnitId: SourceUnitId,
    range: Schema.NullOr(UnitRange),
  }),
]);
const Delivered = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("record"), ref: RecordRef }),
  Schema.Struct({ kind: Schema.Literal("source"), sourceUnitId: SourceUnitId }),
]);
const CallerUnavailable = Schema.Struct({
  kind: Schema.Literal("unavailable-for-caller"),
  reason: Schema.Literals(["external-client", "peer-link", "no-thread"]),
});
export const RetrievalOutcome = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("results"),
    text: Schema.String,
    delivered: Schema.Array(Delivered),
    truncated: Schema.Boolean,
    freshness: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("current"), revision: AccountRevision }),
      Schema.Struct({
        kind: Schema.Literal("stale"),
        reason: Schema.Literal("relay-unreachable"),
        lastSyncedRevision: AccountRevision,
      }),
    ]),
  }),
  Schema.Struct({ kind: Schema.Literal("not-found") }),
  Schema.Struct({
    kind: Schema.Literals(["unavailable", "context-unavailable"]),
    reason: Schema.String,
  }),
  CallerUnavailable,
]);
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocation.McpInvocationContext,
    SharedContext.SharedContext,
    ProviderSessionManager.ProviderSessionManagerV2,
  ],
};
const Retrieve = Tool.make("cocode_shared_context_retrieve", {
  ...shared,
  description:
    "Retrieve historical shared data for this authenticated CoCode thread. Current controls and project links apply. External MCP clients receive unavailable.",
  parameters: Schema.Struct({ query: RetrievalQuery }),
  success: RetrievalOutcome,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocation.hiddenFromOutsideClients)
  .annotate(McpToolExposure.DirectTool, true);
const Propose = Tool.make("cocode_shared_context_propose", {
  ...shared,
  description:
    "Propose one shared-context control (correct-memory, forget-memory, resolve-review, decide-proposal, set-work-scope, or non-archive delete-scope) for the user to decide. This tool cannot apply controls, archive or wipe the whole account, rename projects, toggle thread capture, or approve a pending request.",
  parameters: Schema.Struct({ command: AgentProposalCommand }),
  success: Schema.Union([
    CallerUnavailable,
    Schema.Struct({ kind: Schema.Literal("pending-user-decision"), requestId: ControlRequestId }),
    Schema.Struct({ kind: Schema.Literal("unavailable"), reason: Schema.String }),
  ]),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocation.hiddenFromOutsideClients)
  .annotate(McpToolExposure.DirectTool, true);
export const SharedContextToolkit = Toolkit.make(Retrieve, Propose);
