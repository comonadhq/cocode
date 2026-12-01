import {
  ProjectId,
  ThreadId,
  NonNegativeInt,
  type EnvironmentId,
  type OrchestrationV2DomainEvent,
} from "@cocode/contracts";
import {
  AccountId,
  SharedProjectId,
  SourceOrigin,
  SourceClass,
  HydratedEntity,
  WorkScope,
  WorkScopeId,
  SourceUnitManifest,
} from "@cocode/contracts/sharedContext";
import {
  classifyDispatch,
  decideCapture,
  maskCredentials,
} from "@cocode/shared/sharedContext/capture";
import { entityKey } from "./sync.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { SharedContextStoreError } from "./SharedContextTypes.ts";
import { Partition } from "./SharedContextStore.ts";

const Scope = {
  accountId: AccountId,
  sharedProjectId: SharedProjectId,
  origin: SourceOrigin.members[0],
};
export const CaptureStamp = Schema.Union([
  Schema.TaggedStruct("capture", Scope),
  Schema.TaggedStruct("gap", {
    ...Scope,
    reason: Schema.Literals(["capture-paused", "not-captured"]),
  }),
]);
export type CaptureStamp = typeof CaptureStamp.Type;
export const CaptureHeader = Schema.Struct({
  sequence: NonNegativeInt,
  projectId: ProjectId,
  threadId: ThreadId,
  sourceClass: SourceClass,
  stamp: CaptureStamp,
  workScope: Schema.optional(WorkScope),
  observation: SourceUnitManifest.fields.observation,
});
export type CaptureHeader = typeof CaptureHeader.Type;

const decodePartitions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ state_json: Schema.fromJsonString(Partition) })),
);
const decodeEntities = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ entity_json: Schema.fromJsonString(HydratedEntity) })),
);
const encodeHeader = Schema.encodeEffect(Schema.fromJsonString(CaptureHeader));
const decodeHeaders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ header_json: Schema.fromJsonString(CaptureHeader) })),
);
const encodeScope = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export const scopeFromHost = (
  stamp: CaptureStamp,
  host: { readonly branch: string | null; readonly label: string },
): WorkScope => {
  const label = maskCredentials(host.label, { detectors: [], marks: [] });
  const branch =
    host.branch === null ? null : maskCredentials(host.branch, { detectors: [], marks: [] });
  return {
    workScopeId: WorkScopeId.make(encodeScope([stamp.origin.environmentId, stamp.origin.threadId])),
    sharedProjectId: stamp.sharedProjectId,
    environmentId: stamp.origin.environmentId,
    threadId: stamp.origin.threadId,
    branch: branch === null || branch.ranges.length > 0 ? null : branch.text,
    label: label.text.trim() || stamp.origin.threadId,
  };
};

export const classifyCommittedSource = (event: OrchestrationV2DomainEvent): SourceClass | null => {
  if (event.sourceOrigin === "provider-import") return "imported-artifact";
  switch (event.type) {
    case "message.updated": {
      const message = event.payload;
      if (message.role === "system") return "runtime-guidance";
      if (message.role === "assistant") return "agent-output";
      return classifyDispatch({
        origin: event.sourceOrigin === "provider" ? "provider-import" : "committed-dispatch",
        createdBy: message.createdBy,
        guest: message.context?.guest !== undefined,
        senderThreadId: message.senderThreadId ?? null,
        providerSubagent: false,
        scheduledTrigger:
          message.scheduledTaskId === undefined
            ? null
            : message.id.includes(":webhook:")
              ? "webhook"
              : "schedule",
      });
    }
    case "turn-item.updated":
      switch (event.payload.type) {
        case "user_message":
        case "assistant_message":
          return null;
        case "command_execution":
        case "file_change":
        case "file_search":
          return "repository-observation";
        case "web_search":
          return "fetched-external";
        case "dynamic_tool":
          return /shared_context_(?:retrieve|search|read)/u.test(event.payload.toolName ?? "")
            ? "echo"
            : "fetched-external";
        default:
          return "agent-output";
      }
    case "checkpoint.captured":
      return "repository-observation";
    case "plan.updated":
      return "agent-output";
    default:
      return null;
  }
};

export const loadCapturePolicy = Effect.fn("SharedContextCapturePolicy.load")(
  function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly environmentId: EnvironmentId;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const partitions = yield* decodePartitions(
      yield* sql`SELECT state_json FROM shared_context_partitions
      WHERE json_extract(state_json, '$.kind') = 'active'`,
    );
    const partition = partitions[0]?.state_json;
    if (
      partitions.length !== 1 ||
      partition === undefined ||
      partition.kind !== "active" ||
      partition.cursor === null ||
      (partition.mode !== "current" && partition.mode !== "relay-unreachable")
    )
      return null;
    const controlKey = entityKey({ _tag: "controls" });
    const linkKey = entityKey({
      _tag: "link",
      environmentId: input.environmentId,
      localProjectId: input.projectId,
    });
    const entities = yield* decodeEntities(
      yield* sql`SELECT entity_json FROM shared_context_cache
      WHERE account_id = ${partition.accountId} AND entity_key IN (${controlKey}, ${linkKey})`,
    );
    const controls = entities.find((row) => row.entity_json._tag === "controls")?.entity_json;
    const link = entities.find((row) => row.entity_json._tag === "link")?.entity_json;
    if (controls?._tag !== "controls" || link?._tag !== "link") return null;
    const threadPolicy =
      controls.threadCapturePolicies?.find(
        (policy) =>
          policy.environmentId === input.environmentId && policy.threadId === input.threadId,
      ) ?? null;
    const decision = decideCapture({
      capturePaused: controls.controls.capturePaused,
      link: link.link,
      observedRevision: partition.cursor,
      threadPolicy,
    });
    const scope = {
      accountId: partition.accountId,
      sharedProjectId: link.link.sharedProjectId,
      origin: {
        _tag: "capture" as const,
        environmentId: input.environmentId,
        bindingId: partition.bindingId,
        localProjectId: input.projectId,
        threadId: input.threadId,
        linkGeneration: link.link.generation,
        policyRevision: partition.cursor,
      },
    };
    return decision.kind === "capture"
      ? { _tag: "capture" as const, ...scope }
      : { _tag: "gap" as const, ...scope, reason: decision.reason };
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "capture-policy", cause })),
);

export const stampCaptureHeader = Effect.fn("SharedContextCapturePolicy.stamp")(
  function* (
    input: Omit<CaptureHeader, "stamp" | "workScope"> & {
      readonly hostScope?: { readonly branch: string | null; readonly label: string };
    },
  ) {
    const sql = yield* SqlClient.SqlClient;
    const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const stamp = yield* loadCapturePolicy({
      ...input,
      environmentId: yield* identity.getEnvironmentId,
    });
    if (stamp === null) return;
    const header = yield* encodeHeader({
      ...input,
      stamp,
      ...(input.hostScope === undefined
        ? {}
        : { workScope: scopeFromHost(stamp, input.hostScope) }),
    });
    yield* sql`INSERT INTO shared_context_capture_headers (sequence, account_id, header_json)
      VALUES (${input.sequence}, ${stamp.accountId}, ${header}) ON CONFLICT(sequence) DO NOTHING`;
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "stamp-capture", cause })),
);

export const readCaptureHeader = Effect.fn("SharedContextCapturePolicy.read")(
  function* (sequence: number) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* decodeHeaders(
      yield* sql`SELECT header_json FROM shared_context_capture_headers WHERE sequence = ${sequence}`,
    );
    return rows[0]?.header_json ?? null;
  },
  Effect.mapError(
    (cause) => new SharedContextStoreError({ operation: "read-capture-header", cause }),
  ),
);
