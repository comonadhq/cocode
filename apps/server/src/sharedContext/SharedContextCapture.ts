import type { ProjectId } from "@cocode/contracts/baseSchemas";
import {
  ContentDigest,
  SourceStreamKey,
  SourceUnitId,
  type CoverageGap,
  type SourceClass,
} from "@cocode/contracts/sharedContext";
import * as SourceCapture from "@cocode/provider-core/server/SourceCapture";
import {
  captureFragments,
  classifySegment,
  maskCredentials,
  planChunks,
  rehydrateMaskedText,
  segmentClass,
  SOURCE_CHUNK_BYTES,
  type MaskedText,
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
  type MaskedDispatchSegment,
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
      readonly preMasked?: MaskedText;
      readonly maskedSegments?: ReadonlyArray<MaskedDispatchSegment>;
      readonly settlePending?: {
        readonly logicalKey: string;
      };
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
        ...(input.turnItemId === undefined
          ? {}
          : {
              nativeCapture: {
                accountId: stamp.accountId,
                threadId: input.threadId,
                turnItemId: input.turnItemId,
              },
            }),
        ...(input.settlePending === undefined
          ? {}
          : {
              settlePending: {
                accountId: stamp.accountId,
                threadId: input.threadId,
                logicalKey: input.settlePending.logicalKey,
              },
            }),
      });
      return { kind: "gap", reason: stamp.reason };
    }
    const baseClass = input.header?.sourceClass ?? input.sourceClass;
    const resolvedMaskedSegments = input.maskedSegments ?? input.header?.maskedSegments;
    const captureItems: ReadonlyArray<{
      readonly sourceKey: string;
      readonly text: string;
      readonly preMasked?: MaskedText;
      readonly sourceClass: SourceClass;
      readonly checkEchoReceipts: boolean;
      readonly useLegacyMarkerClassify: boolean;
    }> =
      resolvedMaskedSegments !== undefined
        ? resolvedMaskedSegments.flatMap((segment, index) => {
            const resolved = segmentClass(baseClass, segment);
            if (resolved === "skip") return [];
            return [
              {
                sourceKey:
                  resolvedMaskedSegments.length === 1
                    ? input.sourceKey
                    : `${input.sourceKey}:seg:${index}`,
                text: segment.text,
                preMasked: rehydrateMaskedText({ text: segment.text, ranges: segment.ranges }),
                sourceClass: resolved,
                checkEchoReceipts: segment.kind === "authored",
                useLegacyMarkerClassify: false,
              },
            ];
          })
        : input.segments !== undefined
          ? input.segments.flatMap((segment, index) => {
              const resolved = segmentClass(baseClass, segment);
              if (resolved === "skip") return [];
              return [
                {
                  sourceKey:
                    input.segments?.length === 1
                      ? input.sourceKey
                      : `${input.sourceKey}:seg:${index}`,
                  text: segment.text,
                  ...(input.segments?.length === 1 &&
                  input.preMasked !== undefined &&
                  segment.text === input.preMasked.text
                    ? { preMasked: input.preMasked }
                    : {}),
                  sourceClass: resolved,
                  checkEchoReceipts: segment.kind === "authored",
                  useLegacyMarkerClassify: false,
                },
              ];
            })
          : [
              {
                sourceKey: input.sourceKey,
                text: input.text,
                ...(input.preMasked !== undefined && input.text === input.preMasked.text
                  ? { preMasked: input.preMasked }
                  : {}),
                sourceClass: baseClass,
                checkEchoReceipts: true,
                useLegacyMarkerClassify: true,
              },
            ];

    const units: SharedContextStore.CapturedUnit[] = [];
    const committedGaps: Array<{
      readonly accountId: typeof stamp.accountId;
      readonly sharedProjectId: typeof stamp.sharedProjectId;
      readonly workScopeId: typeof workScope extends undefined
        ? null
        : NonNullable<typeof workScope>["workScopeId"] | null;
      readonly gap: CoverageGap;
    }> = [];

    for (const item of captureItems) {
      const receiptIds = item.checkEchoReceipts
        ? [
            ...new Set(
              [
                ...item.text.matchAll(
                  /<cocode-shared-context-receipt\s+delivery-id=\\*"(shared-context:[a-f0-9]{48})\\*"/gu,
                ),
              ].flatMap((match) => (match[1] === undefined ? [] : [DeliveryId.make(match[1])])),
            ),
          ]
        : [];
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
          : item.useLegacyMarkerClassify
            ? classifySegment(item.sourceClass, { kind: "dispatch-text", text: item.text })
            : item.sourceClass;
      const itemPositionKey =
        item.sourceKey === input.sourceKey
          ? positionKey
          : SourceStreamKey.make(
              yield* digest(
                encoder.encode(
                  encodeIdentity([
                    environmentId,
                    input.driver,
                    input.threadId,
                    item.sourceKey,
                    String(input.ordinal),
                  ]),
                ),
              ),
            );
      const masked = item.preMasked ?? maskCredentials(item.text, { detectors: [], marks: [] });
      const maskedDigest = yield* digest(encoder.encode(masked.text));
      const streamKey = SourceStreamKey.make(
        yield* digest(
          encoder.encode(
            encodeIdentity([
              stamp.accountId,
              stamp.origin.bindingId,
              stamp.sharedProjectId,
              String(stamp.origin.linkGeneration),
              itemPositionKey,
              maskedDigest,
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
            maskedDigest,
          ]),
        ),
      );
      const { kept, droppedFragments } = captureFragments(masked, SOURCE_CHUNK_BYTES);
      const totalBytes = encoder.encode(masked.text).byteLength;
      const keptBytes = kept.reduce(
        (sum, fragment) => sum + encoder.encode(fragment.text).byteLength,
        0,
      );
      const truncatedBytes = Math.max(0, totalBytes - keptBytes);
      const truncationGap: CoverageGap | null =
        droppedFragments > 0
          ? {
              streamKey,
              range: { first: kept.length, last: kept.length + droppedFragments - 1 },
              reason: "cocode-truncated",
              ...(truncatedBytes > 0 ? { droppedBytes: truncatedBytes } : {}),
            }
          : null;
      if (truncationGap !== null) {
        committedGaps.push({
          accountId: stamp.accountId,
          sharedProjectId: stamp.sharedProjectId,
          workScopeId: workScope?.workScopeId ?? null,
          gap: truncationGap,
        });
      }
      for (const [part, body] of kept.entries()) {
        const bytes = encoder.encode(body.text);
        const contentDigest = yield* digest(bytes);
        const range = { first: part, last: part };
        const gaps: CoverageGap[] = [];
        if (part === 0 && ((input.droppedBytes ?? 0) > 0 || input.gapReason !== undefined)) {
          gaps.push({
            streamKey,
            range,
            reason: input.gapReason ?? "cocode-truncated",
            ...(input.droppedBytes === undefined ? {} : { droppedBytes: input.droppedBytes }),
          });
        }
        if (part === kept.length - 1 && truncationGap !== null) {
          gaps.push(truncationGap);
        }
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
            fragment: { group, index: part, count: kept.length },
          },
        });
      }
    }

    const committed = yield* store.commitCapture({
      throughSequence: input.throughSequence ?? null,
      units,
      gaps: committedGaps,
      ...(input.turnItemId === undefined
        ? {}
        : {
            nativeCapture: {
              accountId: stamp.accountId,
              threadId: input.threadId,
              turnItemId: input.turnItemId,
            },
          }),
      ...(input.settlePending === undefined
        ? {}
        : {
            settlePending: {
              accountId: stamp.accountId,
              threadId: input.threadId,
              logicalKey: input.settlePending.logicalKey,
            },
          }),
    });
    return { kind: "captured", units: committed ? units.length : 0 };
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
