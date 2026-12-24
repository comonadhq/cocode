import {
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  NonNegativeInt,
  type EnvironmentId,
} from "@cocode/contracts/baseSchemas";
import {
  OrchestrationV2DomainEventJson,
  type OrchestrationV2DomainEvent,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import {
  AccountId,
  SharedProjectId,
  SourceOrigin,
  SourceClass,
  HydratedEntity,
  WorkScope,
  WorkScopeId,
  SourceUnitManifest,
  MaskedRange,
} from "@cocode/contracts/sharedContext";
import {
  classifyDispatch,
  decideCapture,
  maskCapturedText,
  maskCredentials,
  observationOf,
  rehydrateMaskedText,
  type DispatchSegment,
  type MaskedText,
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
const SegmentKind = Schema.Literals(["authored", "runtime-guidance", "retrieval-echo"]);
export type SegmentKind = typeof SegmentKind.Type;
const MaskedDispatchSegmentSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("authored"),
    text: Schema.String,
    ranges: Schema.Array(MaskedRange),
  }),
  Schema.Struct({
    kind: Schema.Literal("injected"),
    source: Schema.Literals(["runtime-guidance", "retrieval-echo", "shared-context-brief"]),
    text: Schema.String,
    ranges: Schema.Array(MaskedRange),
  }),
]);
export type MaskedDispatchSegment = typeof MaskedDispatchSegmentSchema.Type;
export const CaptureHeader = Schema.Struct({
  sequence: NonNegativeInt,
  projectId: ProjectId,
  threadId: ThreadId,
  sourceClass: SourceClass,
  stamp: CaptureStamp,
  workScope: Schema.optional(WorkScope),
  observation: SourceUnitManifest.fields.observation,
  segmentKind: Schema.optional(SegmentKind),
  maskedSegments: Schema.optional(Schema.Array(MaskedDispatchSegmentSchema)),
});
export type CaptureHeader = typeof CaptureHeader.Type;
const MaskedPendingPayload = Schema.TaggedStruct("masked-pending", {
  text: Schema.String,
  ranges: Schema.Array(MaskedRange),
});
const encodeMaskedPending = Schema.encodeEffect(Schema.fromJsonString(MaskedPendingPayload));
const decodeMaskedPending = Schema.decodeUnknownOption(Schema.fromJsonString(MaskedPendingPayload));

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
const encodeDomainEvent = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2DomainEventJson),
);
const decodePendingRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      account_id: AccountId,
      thread_id: ThreadId,
      logical_key: Schema.String,
      last_sequence: NonNegativeInt,
      driver: ProviderDriverKind,
      header_json: Schema.fromJsonString(CaptureHeader),
      event_json: Schema.String,
    }),
  ),
);
const decodePendingBoundaryRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      boundary: Schema.NullOr(Schema.Literals(["settled", "interrupted"])),
    }),
  ),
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

const WORKSPACE_FILE_READ_TOOL =
  /^(?:read|glob|grep|ls|read_file|list_dir|find_by_name|grep_search)$/iu;

const NON_TERMINAL_TURN_ITEM_STATUSES = new Set(["idle", "pending", "running", "waiting"]);
const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

export type CommittedCaptureDecision =
  | { readonly kind: "skip" }
  | {
      readonly kind: "seal-run";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly scope: "same-run" | "other-runs";
    }
  | {
      readonly kind: "pending";
      readonly logicalKey: string;
      readonly runId: RunId | null;
      readonly sourceClass: SourceClass;
      readonly observation: NonNullable<SourceUnitManifest["observation"]>;
      readonly subagentPrompt: boolean;
    }
  | {
      readonly kind: "terminal";
      readonly logicalKey: string | null;
      readonly runId: RunId | null;
      readonly turnItemId: TurnItemId | null;
      readonly sourceClass: SourceClass;
      readonly observation: NonNullable<SourceUnitManifest["observation"]>;
      readonly subagentPrompt: boolean;
    };

const classifyCommittedSource = (event: OrchestrationV2DomainEvent): SourceClass | null => {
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
        case "dynamic_tool": {
          const toolName = event.payload.toolName ?? "";
          if (/shared_context_(?:retrieve|search|read)/iu.test(toolName)) return "echo";
          if (WORKSPACE_FILE_READ_TOOL.test(toolName)) return "repository-observation";
          return "fetched-external";
        }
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

const removesAttachments = (event: OrchestrationV2DomainEvent) =>
  event.cleanup === true &&
  (event.type === "message.updated" || event.type === "turn-item.updated") &&
  "removedAttachments" in event.payload &&
  event.payload.removedAttachments !== undefined;

export const committedCaptureDecision = (
  event: OrchestrationV2DomainEvent,
): CommittedCaptureDecision => {
  if (removesAttachments(event)) return { kind: "skip" };
  if (event.type === "run.updated") {
    return {
      kind: "seal-run",
      threadId: event.threadId,
      runId: event.payload.id,
      scope: TERMINAL_RUN_STATUSES.has(event.payload.status) ? "same-run" : "other-runs",
    };
  }
  const sourceClass = classifyCommittedSource(event);
  if (sourceClass === null) return { kind: "skip" };
  switch (event.type) {
    case "message.updated": {
      const message = event.payload;
      const logicalKey = `message:${message.id}`;
      if (message.streaming) {
        return {
          kind: "pending",
          logicalKey,
          runId: message.runId,
          sourceClass,
          observation: "unknown",
          subagentPrompt: message.role === "user",
        };
      }
      return {
        kind: "terminal",
        logicalKey,
        runId: message.runId,
        turnItemId: null,
        sourceClass,
        observation: "unknown",
        subagentPrompt: message.role === "user",
      };
    }
    case "turn-item.updated": {
      const item = event.payload;
      if (item.toolNonExecutionKind !== undefined) return { kind: "skip" };
      const logicalKey = `turn-item:${item.id}`;
      const streaming = "streaming" in item && item.streaming === true;
      if (NON_TERMINAL_TURN_ITEM_STATUSES.has(item.status) || streaming) {
        return {
          kind: "pending",
          logicalKey,
          runId: item.runId,
          sourceClass,
          observation: "unknown",
          subagentPrompt: false,
        };
      }
      const isFileReadOrChange = item.type === "file_change" || item.type === "file_search";
      const observation =
        item.status === "completed" && isFileReadOrChange
          ? observationOf({ kind: "file-read" })
          : observationOf({ kind: "untyped" });
      return {
        kind: "terminal",
        logicalKey,
        runId: item.runId,
        turnItemId: item.id,
        sourceClass,
        observation,
        subagentPrompt: false,
      };
    }
    case "checkpoint.captured":
      return {
        kind: "terminal",
        logicalKey: null,
        runId: null,
        turnItemId: null,
        sourceClass,
        observation: observationOf({ kind: "repository-state" }),
        subagentPrompt: false,
      };
    case "plan.updated":
      return {
        kind: "terminal",
        logicalKey: null,
        runId: null,
        turnItemId: null,
        sourceClass,
        observation: observationOf({ kind: "untyped" }),
        subagentPrompt: false,
      };
    default:
      return { kind: "skip" };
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

export const committedSegmentKind = (sourceClass: SourceClass): SegmentKind =>
  sourceClass === "runtime-guidance"
    ? "runtime-guidance"
    : sourceClass === "echo"
      ? "retrieval-echo"
      : "authored";

export const committedSegmentsFor = (
  kind: SegmentKind,
  text: string,
): ReadonlyArray<DispatchSegment> =>
  kind === "runtime-guidance"
    ? [{ kind: "injected", source: "runtime-guidance", text }]
    : kind === "retrieval-echo"
      ? [{ kind: "injected", source: "retrieval-echo", text }]
      : [{ kind: "authored", text }];

const maskDispatchSegments = (
  segments: ReadonlyArray<DispatchSegment>,
): ReadonlyArray<MaskedDispatchSegment> =>
  segments.map((segment) => {
    const masked = maskCapturedText(segment.text);
    return segment.kind === "authored"
      ? { kind: "authored", text: masked.text, ranges: masked.ranges }
      : { kind: "injected", source: segment.source, text: masked.text, ranges: masked.ranges };
  });

const extractEventSegments = (
  event: OrchestrationV2DomainEvent,
): ReadonlyArray<DispatchSegment> | undefined => {
  if (event.type !== "message.updated" || event.payload.notification === undefined)
    return undefined;
  const notification = event.payload.notification;
  const guidanceText = [notification.summary, notification.detail]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("\n");
  const segments: DispatchSegment[] = [];
  if (guidanceText.length > 0) {
    segments.push({ kind: "injected", source: "runtime-guidance", text: guidanceText });
  }
  if (event.payload.text.trim().length > 0 && event.payload.text !== guidanceText) {
    segments.push({ kind: "authored", text: event.payload.text });
  }
  return segments.length > 0 ? segments : undefined;
};

export const stampCaptureHeader = Effect.fn("SharedContextCapturePolicy.stamp")(
  function* (
    input: Omit<CaptureHeader, "stamp" | "workScope" | "maskedSegments"> & {
      readonly hostScope?: { readonly branch: string | null; readonly label: string };
      readonly event?: OrchestrationV2DomainEvent;
      readonly segments?: ReadonlyArray<DispatchSegment>;
    },
  ) {
    const sql = yield* SqlClient.SqlClient;
    const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const stamp = yield* loadCapturePolicy({
      ...input,
      environmentId: yield* identity.getEnvironmentId,
    });
    if (stamp === null) return;
    const rawSegments =
      input.segments ?? (input.event === undefined ? undefined : extractEventSegments(input.event));
    const maskedSegments =
      stamp._tag === "capture" && rawSegments !== undefined
        ? maskDispatchSegments(rawSegments)
        : undefined;
    const header = yield* encodeHeader({
      sequence: input.sequence,
      projectId: input.projectId,
      threadId: input.threadId,
      sourceClass: input.sourceClass,
      observation: input.observation,
      segmentKind: input.segmentKind ?? committedSegmentKind(input.sourceClass),
      stamp,
      ...(input.hostScope === undefined
        ? {}
        : { workScope: scopeFromHost(stamp, input.hostScope) }),
      ...(maskedSegments === undefined ? {} : { maskedSegments }),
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

export const hasNativeCaptureRow = Effect.fnUntraced(function* (input: {
  readonly accountId: AccountId;
  readonly threadId: ThreadId;
  readonly turnItemId: TurnItemId;
}) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`SELECT 1 AS present FROM shared_context_native_captures
    WHERE account_id = ${input.accountId}
      AND thread_id = ${input.threadId}
      AND turn_item_id = ${input.turnItemId}
    LIMIT 1`;
  return rows.length > 0;
});

export const recordPendingCapture = Effect.fn("SharedContextCapturePolicy.recordPending")(
  function* (input: {
    readonly sequence: number;
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly logicalKey: string;
    readonly runId: RunId | null;
    readonly driver: ProviderDriverKind;
    readonly sourceClass: SourceClass;
    readonly observation: NonNullable<SourceUnitManifest["observation"]>;
    readonly hostScope?: { readonly branch: string | null; readonly label: string };
    readonly event: OrchestrationV2DomainEvent;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const stamp = yield* loadCapturePolicy({
      projectId: input.projectId,
      threadId: input.threadId,
      environmentId: yield* identity.getEnvironmentId,
    });
    if (stamp === null) return;
    const rawSegments = stamp._tag === "capture" ? extractEventSegments(input.event) : undefined;
    const maskedSegments =
      rawSegments === undefined ? undefined : maskDispatchSegments(rawSegments);
    const masked =
      stamp._tag === "capture" && maskedSegments === undefined
        ? maskCapturedText(yield* encodeDomainEvent(input.event))
        : null;
    const header = yield* encodeHeader({
      sequence: input.sequence,
      projectId: input.projectId,
      threadId: input.threadId,
      sourceClass: input.sourceClass,
      observation: input.observation,
      segmentKind: committedSegmentKind(input.sourceClass),
      stamp,
      ...(input.hostScope === undefined
        ? {}
        : { workScope: scopeFromHost(stamp, input.hostScope) }),
      ...(maskedSegments === undefined ? {} : { maskedSegments }),
    });
    const eventJson =
      masked === null
        ? "{}"
        : yield* encodeMaskedPending({
            _tag: "masked-pending",
            text: masked.text,
            ranges: masked.ranges,
          });
    yield* sql`INSERT INTO shared_context_pending_captures (
      account_id, thread_id, logical_key, run_id, first_sequence, last_sequence,
      driver, source_class, header_json, event_json, boundary
    ) VALUES (
      ${stamp.accountId}, ${input.threadId}, ${input.logicalKey}, ${input.runId},
      ${input.sequence}, ${input.sequence}, ${input.driver}, ${input.sourceClass},
      ${header}, ${eventJson}, NULL
    )
    ON CONFLICT(account_id, thread_id, logical_key) DO UPDATE SET
      run_id = COALESCE(excluded.run_id, shared_context_pending_captures.run_id),
      last_sequence = excluded.last_sequence,
      driver = excluded.driver,
      source_class = excluded.source_class,
      header_json = excluded.header_json,
      event_json = excluded.event_json
    WHERE shared_context_pending_captures.boundary IS NULL`;
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "record-pending", cause })),
);

export const sealPendingCaptures = Effect.fn("SharedContextCapturePolicy.sealPending")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly scope: "same-run" | "other-runs";
  }) {
    const sql = yield* SqlClient.SqlClient;
    if (input.scope === "same-run") {
      yield* sql`UPDATE shared_context_pending_captures SET boundary = 'interrupted'
        WHERE thread_id = ${input.threadId}
          AND boundary IS NULL
          AND (run_id = ${input.runId} OR run_id IS NULL)`;
    } else {
      yield* sql`UPDATE shared_context_pending_captures SET boundary = 'interrupted'
        WHERE thread_id = ${input.threadId}
          AND boundary IS NULL
          AND (run_id IS NULL OR run_id <> ${input.runId})`;
    }
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "seal-pending", cause })),
);

/** Returns false when a sealed boundary already froze this logical item so late post-boundary updates cannot stamp a second capture. */
export const claimTerminalPendingSlot = Effect.fn("SharedContextCapturePolicy.claimTerminalSlot")(
  function* (input: {
    readonly accountId: AccountId;
    readonly threadId: ThreadId;
    readonly logicalKey: string;
    readonly sequence: number;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* decodePendingBoundaryRows(
      yield* sql`SELECT boundary FROM shared_context_pending_captures
        WHERE account_id = ${input.accountId}
          AND thread_id = ${input.threadId}
          AND logical_key = ${input.logicalKey}
        LIMIT 1`,
    );
    const existing = rows[0];
    if (existing !== undefined && existing.boundary !== null) return false;
    if (existing !== undefined) {
      yield* sql`UPDATE shared_context_pending_captures SET boundary = 'settled', event_json = '{}', header_json = '{}', last_sequence = MAX(last_sequence, ${input.sequence})
        WHERE account_id = ${input.accountId}
          AND thread_id = ${input.threadId}
          AND logical_key = ${input.logicalKey}
          AND boundary IS NULL`;
    }
    return true;
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "claim-terminal", cause })),
);

export interface InterruptedPendingCapture {
  readonly accountId: AccountId;
  readonly threadId: ThreadId;
  readonly logicalKey: string;
  readonly lastSequence: number;
  readonly driver: ProviderDriverKind;
  readonly header: CaptureHeader;
  readonly eventJson: string;
  readonly preMasked: MaskedText | undefined;
}

export const readInterruptedPendingCaptures = Effect.fn(
  "SharedContextCapturePolicy.readInterruptedPending",
)(
  function* (limit: number) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* decodePendingRows(
      yield* sql`SELECT account_id, thread_id, logical_key, last_sequence, driver, header_json, event_json
        FROM shared_context_pending_captures
        WHERE boundary = 'interrupted'
        ORDER BY last_sequence ASC
        LIMIT ${limit}`,
    );
    return rows.map((row): InterruptedPendingCapture => {
      const decoded = decodeMaskedPending(row.event_json);
      return {
        accountId: row.account_id,
        threadId: row.thread_id,
        logicalKey: row.logical_key,
        lastSequence: row.last_sequence,
        driver: row.driver,
        header: row.header_json,
        eventJson: decoded._tag === "Some" ? decoded.value.text : row.event_json,
        preMasked:
          decoded._tag === "Some"
            ? rehydrateMaskedText({ text: decoded.value.text, ranges: decoded.value.ranges })
            : undefined,
      };
    });
  },
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "read-interrupted", cause })),
);
