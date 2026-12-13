import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  GUEST_HISTORY_ROUTE,
  GUEST_ROUTE_PREFIX,
  GUEST_SHARE_PARAM,
  GuestShareId,
  GuestStreamEvent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2TurnItem,
  ThreadId,
  guestSessionCookieName,
} from "@cocode/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { buildBoundedThreadStreamSnapshot } from "../orchestration-v2/ThreadStream.ts";
import { GuestShareService } from "./GuestShareService.ts";
import * as GuestHttp from "./http.ts";

const decodeObject = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));
const decodeEnvelope = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ item: Schema.Record(Schema.String, Schema.Unknown) })),
);
const decodeGuestStreamEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(GuestStreamEvent)),
);
const decodeHistoryPage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ThreadHistoryPage),
);
const decodeTurnItem = Schema.decodeUnknownEffect(OrchestrationV2TurnItem);

it.effect(
  "[control:sync-fix-48474-guest] negotiates compact guest SSE snapshots and history pages on the wire",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const shareId = GuestShareId.make("share-compact");
        const threadId = ThreadId.make("thread:guest-compact");
        const now = DateTime.makeUnsafe("2026-10-05T00:00:00.000Z");
        const base = idleThreadProjection(liveThreadShell(threadId, { activeRunId: null }));
        const turnItem = yield* decodeTurnItem({
          id: "item:guest-1",
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          type: "assistant_message",
          status: "completed",
          title: null,
          messageId: "msg:guest-1",
          text: "Compact guest wire check",
          streaming: false,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        });
        const projection: typeof base = {
          ...base,
          turnItems: [turnItem],
          visibleTurnItems: [
            {
              sourceThreadId: threadId,
              sourceItemId: turnItem.id,
              visibility: "local",
              position: 0,
              item: turnItem,
            },
          ],
        };
        const seenStreamOptions: Array<Parameters<GuestShareService["Service"]["stream"]>[1]> = [];
        const layerApp = GuestHttp.layer.pipe(
          Layer.provideMerge(
            Layer.mock(GuestShareService)({
              stream: (_session, options) => {
                seenStreamOptions.push(options);
                return Effect.succeed(
                  Stream.succeed<GuestStreamEvent>({
                    type: "thread",
                    item: buildBoundedThreadStreamSnapshot({
                      snapshotSequence: 4,
                      projection,
                      ...(options?.compactTurnItems === true ? { compactTurnItems: true } : {}),
                      ...(options?.dedupeBodies === true ? { dedupeBodies: true } : {}),
                      ...(options?.compactIds === true ? { compactIds: true } : {}),
                    }),
                  }),
                );
              },
              history: () =>
                Effect.succeed({
                  snapshotSequence: 4,
                  items: projection.visibleTurnItems,
                  nextCursor: null,
                  hasMoreHistory: false,
                }),
            }),
          ),
          Layer.provideMerge(
            Layer.mergeAll(NodeHttpPlatform.layer, NodeServices.layer, NodeCrypto.layerDigest),
          ),
        );
        const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const cookie = `${guestSessionCookieName(shareId)}=session-token`;

        const defaultStreamResponse = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}`,
              { headers: { cookie } },
            ),
          ),
        );
        assert.strictEqual(defaultStreamResponse.status, 200);
        assert.strictEqual(
          defaultStreamResponse.headers.get("cache-control"),
          "no-store, no-transform",
        );
        const defaultSseText = yield* Effect.promise(() => defaultStreamResponse.text());
        const defaultDataLine = defaultSseText
          .split("\n")
          .find((line) => line.startsWith("data: "));
        if (!defaultDataLine) return assert.fail("Missing SSE data");
        const defaultRawEvent = decodeEnvelope(defaultDataLine.slice("data: ".length));
        assert.isUndefined(defaultRawEvent.item.ids);
        const defaultDecodedEvent = decodeGuestStreamEvent(defaultDataLine.slice("data: ".length));
        assert.strictEqual(defaultDecodedEvent.type, "thread");
        if (defaultDecodedEvent.type === "thread" && defaultDecodedEvent.item.kind === "snapshot") {
          assert.isUndefined(defaultDecodedEvent.item.turnItemsOmitLocalVisible);
          assert.strictEqual(defaultDecodedEvent.item.projection.turnItems.length, 1);
        }

        const streamResponse = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}&compactTurnItems=1&dedupeBodies=1&compactIds=1`,
              {
                headers: { cookie },
              },
            ),
          ),
        );
        assert.strictEqual(streamResponse.status, 200);
        assert.strictEqual(streamResponse.headers.get("cache-control"), "no-store, no-transform");
        const sseText = yield* Effect.promise(() => streamResponse.text());
        const dataLine = sseText.split("\n").find((line) => line.startsWith("data: "));
        if (!dataLine) return assert.fail("Missing SSE data");
        const rawEventJson = dataLine.slice("data: ".length);
        const rawEvent = decodeEnvelope(rawEventJson);
        assert.isArray(rawEvent.item.ids);
        const decodedEvent = decodeGuestStreamEvent(rawEventJson);
        assert.strictEqual(decodedEvent.type, "thread");
        if (decodedEvent.type === "thread" && decodedEvent.item.kind === "snapshot") {
          assert.strictEqual(decodedEvent.item.turnItemsOmitLocalVisible, true);
          assert.strictEqual(decodedEvent.item.projection.turnItems.length, 0);
          assert.strictEqual(
            decodedEvent.item.projection.visibleTurnItems[0]?.item.id,
            turnItem.id,
          );
        }
        assert.deepStrictEqual(seenStreamOptions, [
          { compactTurnItems: false, dedupeBodies: false, compactIds: false },
          { compactTurnItems: true, dedupeBodies: true, compactIds: true },
        ]);

        const defaultHistoryResponse = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=c1`,
              { headers: { cookie } },
            ),
          ),
        );
        assert.strictEqual(defaultHistoryResponse.status, 200);
        const defaultRawHistory = decodeObject(
          yield* Effect.promise(() => defaultHistoryResponse.json()),
        );
        assert.isUndefined(defaultRawHistory.ids);

        const historyResponse = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=c1&compactIds=1`,
              { headers: { cookie } },
            ),
          ),
        );
        assert.strictEqual(historyResponse.status, 200);
        const rawHistory = decodeObject(yield* Effect.promise(() => historyResponse.json()));
        assert.isArray(rawHistory.ids);
        const decodedHistory = decodeHistoryPage(rawHistory);
        assert.strictEqual(decodedHistory.items[0]?.item.id, turnItem.id);
        const compressedHistory = yield* Effect.promise(() =>
          handler(
            new Request(
              `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=c1&compactIds=1`,
              { headers: { cookie, "accept-encoding": "br, gzip" } },
            ),
          ),
        );
        assert.strictEqual(compressedHistory.headers.get("cache-control"), "no-store");
        assert.deepStrictEqual(
          yield* Effect.promise(() => compressedHistory.json()),
          defaultRawHistory,
        );
      }),
    ),
);
