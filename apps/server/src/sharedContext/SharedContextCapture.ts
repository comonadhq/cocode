import type { ProjectId } from "@cocode/contracts";
import {
  ContentDigest,
  SourceStreamKey,
  SourceUnitId,
  type CoverageGap,
} from "@cocode/contracts/sharedContext";
import * as SourceCapture from "@cocode/provider-core/server/SourceCapture";
import {
  classifySegment,
  maskCredentials,
  planChunks,
  sliceMaskedText,
} from "@cocode/shared/sharedContext/capture";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import { DeliveryId, type SharedContextStoreError } from "./SharedContextTypes.ts";
import {
  loadCapturePolicy,
  scopeFromHost,
  type CaptureHeader,
} from "./SharedContextCapturePolicy.ts";

const encodeIdentity = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const isCaptureError = Schema.is(SourceCapture.SourceCaptureError);

export const capture = Effect.fn("SharedContextCapture.capture")(
  function* (
    input: SourceCapture.SourceObservation & {
      readonly projectId: ProjectId;
      readonly header?: CaptureHeader;
      readonly throughSequence?: number;
      readonly hostScope?: { readonly branch: string | null; readonly label: string };
    },
  ): Effect.fn.Return<
    SourceCapture.SourceCaptureResult,
    SourceCapture.SourceCaptureError | SharedContextStoreError | PlatformError.PlatformError,
    | SharedContextStore.SharedContextStore
    | ServerEnvironment.ServerEnvironmentIdentity
    | Digest.Digest
    | SqlClient.SqlClient
  > {
    const store = yield* SharedContextStore.SharedContextStore;
    const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const digests = yield* Digest.Digest;
    if (
      !Number.isSafeInteger(input.ordinal) ||
      input.ordinal < 0 ||
      input.sourceKey.length === 0 ||
      (input.droppedBytes !== undefined &&
        (!Number.isSafeInteger(input.droppedBytes) || input.droppedBytes < 0))
    ) {
      return yield* new SourceCapture.SourceCaptureError({
        operation: "input",
        cause: "Invalid source position.",
      });
    }
    const environmentId = yield* identity.getEnvironmentId;
    if (
      input.header !== undefined &&
      (input.header.projectId !== input.projectId ||
        input.header.threadId !== input.threadId ||
        input.header.sequence !== input.ordinal ||
        input.header.stamp.origin.environmentId !== environmentId)
    )
      return yield* new SourceCapture.SourceCaptureError({
        operation: "header",
        cause: "Capture header does not match this source position.",
      });
    const stamp = input.header?.stamp ?? (yield* loadCapturePolicy({ ...input, environmentId }));
    if (stamp === null) return { kind: "inactive" };
    const workScope =
      input.header !== undefined
        ? input.header.workScope
        : input.hostScope === undefined
          ? undefined
          : scopeFromHost(stamp, input.hostScope);
    const observation = input.header?.observation ?? input.observation;
    const digest = (bytes: Uint8Array) =>
      digests
        .digest(Digest.sha256, bytes)
        .pipe(Effect.map((hash) => ContentDigest.make(Hex.encode(hash))));
    const encoder = new TextEncoder();
    const positionKey = SourceStreamKey.make(
      yield* digest(
        encoder.encode(
          encodeIdentity([
            environmentId,
            input.driver,
            input.threadId,
            input.sourceKey,
            String(input.ordinal),
          ]),
        ),
      ),
    );
    if (stamp._tag === "gap") {
      yield* store.commitCapture({
        throughSequence: input.throughSequence ?? null,
        units: [],
        gaps: [
          {
            accountId: stamp.accountId,
            sharedProjectId: stamp.sharedProjectId,
            workScopeId: null,
            gap: {
              streamKey: positionKey,
              range: { first: 0, last: 0 },
              reason: stamp.reason,
            },
          },
        ],
      });
      return { kind: "gap", reason: stamp.reason };
    }
    const receiptIds = [
      ...new Set(
        [
          ...input.text.matchAll(
            /<cocode-shared-context-receipt\s+delivery-id=\\*"(shared-context:[a-f0-9]{48})\\*"/gu,
          ),
        ].flatMap((match) => (match[1] === undefined ? [] : [DeliveryId.make(match[1])])),
      ),
    ];
    const receipts =
      receiptIds.length === 0
        ? []
        : yield* store.readDeliveries({ accountId: stamp.accountId, deliveryIds: receiptIds });
    const records = new Map(
      (input.copiedFrom ?? []).map((ref) => [`${ref.recordId}:${ref.revision}`, ref]),
    );
    const sources = new Map((input.copiedSources ?? []).map((ref) => [ref.sourceUnitId, ref]));
    for (const receipt of receipts) {
      for (const delivered of receipt.delivered) {
        if (delivered.kind === "record")
          records.set(`${delivered.ref.recordId}:${delivered.ref.revision}`, delivered.ref);
        else sources.set(delivered.sourceUnitId, { sourceUnitId: delivered.sourceUnitId });
      }
    }
    const copiedFrom = [...records.values()];
    const copiedSources = [...sources.values()];
    const sourceClass =
      copiedFrom.length + copiedSources.length > 0
        ? "echo"
        : classifySegment(input.header?.sourceClass ?? input.sourceClass, {
            kind: "dispatch-text",
            text: input.text,
          });
    const masked = maskCredentials(input.text, { detectors: [], marks: [] });
    const streamKey = SourceStreamKey.make(
      yield* digest(
        encoder.encode(
          encodeIdentity([
            stamp.accountId,
            stamp.origin.bindingId,
            stamp.sharedProjectId,
            String(stamp.origin.linkGeneration),
            positionKey,
            yield* digest(encoder.encode(masked.text)),
          ]),
        ),
      ),
    );
    const group = yield* digest(
      encoder.encode(
        encodeIdentity([
          stamp.accountId,
          stamp.origin.bindingId,
          stamp.sharedProjectId,
          String(stamp.origin.linkGeneration),
          streamKey,
          String(input.ordinal),
          yield* digest(encoder.encode(masked.text)),
        ]),
      ),
    );
    const units: SharedContextStore.CapturedUnit[] = [];
    let offset = 0;
    while (offset < masked.text.length || (offset === 0 && masked.text.length === 0)) {
      let end = Math.min(masked.text.length, offset + 1_048_576);
      const last = masked.text.charCodeAt(end - 1);
      if (end < masked.text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
      const body = sliceMaskedText(masked, offset, end);
      const bytes = encoder.encode(body.text);
      const contentDigest = yield* digest(bytes);
      const part = units.length;
      const range = { first: part, last: part };
      const gaps: CoverageGap[] =
        part === 0 && ((input.droppedBytes ?? 0) > 0 || input.gapReason !== undefined)
          ? [
              {
                streamKey,
                range,
                reason: input.gapReason ?? "cocode-truncated",
                ...(input.droppedBytes === undefined ? {} : { droppedBytes: input.droppedBytes }),
              },
            ]
          : [];
      const sourceUnitId = SourceUnitId.make(
        yield* digest(
          encoder.encode(
            encodeIdentity([
              stamp.accountId,
              stamp.origin.bindingId,
              stamp.sharedProjectId,
              String(stamp.origin.linkGeneration),
              streamKey,
              String(part),
              String(input.ordinal),
              group,
              sourceClass,
              contentDigest,
            ]),
          ),
        ),
      );
      const chunks = yield* Effect.forEach(planChunks(body), (chunk) =>
        Effect.gen(function* () {
          return {
            index: chunk.index,
            byteLength: chunk.bytes.length,
            digest: yield* digest(chunk.bytes),
          };
        }),
      );
      units.push({
        accountId: stamp.accountId,
        body,
        manifest: {
          sourceUnitId,
          sharedProjectId: stamp.sharedProjectId,
          streamKey,
          range,
          origin: stamp.origin,
          sourceClass,
          ...(copiedFrom.length === 0 ? {} : { copiedFrom }),
          ...(copiedSources.length === 0 ? {} : { copiedSources }),
          ...(observation === undefined ? {} : { observation }),
          ...(workScope === undefined ? {} : { workScopeId: workScope.workScopeId, workScope }),
          gaps,
          masking: body.ranges,
          chunks,
          contentDigest,
          byteLength: bytes.length,
        },
      });
      if (end === masked.text.length) break;
      offset = end;
    }
    yield* store.commitCapture({
      throughSequence: input.throughSequence ?? null,
      units: units.map((unit, index) => ({
        ...unit,
        manifest: { ...unit.manifest, fragment: { group, index, count: units.length } },
      })),
      gaps: [],
    });
    return { kind: "captured", units: units.length };
  },
  Effect.mapError((cause) =>
    isCaptureError(cause)
      ? cause
      : new SourceCapture.SourceCaptureError({ operation: "capture", cause }),
  ),
);

export const layer = Layer.effect(
  SourceCapture.SourceCapture,
  Effect.gen(function* () {
    const store = yield* SharedContextStore.SharedContextStore;
    const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
    const digests = yield* Digest.Digest;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    return SourceCapture.SourceCapture.of({
      record: Effect.fn("SharedContextCapture.record")(function* (observation) {
        const thread = yield* projections
          .getThread(observation.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new SourceCapture.SourceCaptureError({ operation: "thread", cause }),
            ),
          );
        return yield* capture({
          ...observation,
          projectId: thread.projectId,
          hostScope: { branch: thread.branch, label: thread.title },
        }).pipe(
          Effect.provideService(SharedContextStore.SharedContextStore, store),
          Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, identity),
          Effect.provideService(Digest.Digest, digests),
          Effect.provideService(SqlClient.SqlClient, sql),
        );
      }),
    });
  }),
);
