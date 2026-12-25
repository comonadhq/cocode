import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { OrchestrationV2ConversationMessageJson } from "./orchestrationV2.ts";

const decodeMessage = Schema.decodeSync(OrchestrationV2ConversationMessageJson);

it("reads a message whose deleted attachment has a kind and a key this version does not know", () => {
  const message = decodeMessage({
    id: "message:one",
    threadId: "thread:one",
    runId: null,
    nodeId: null,
    createdBy: "user",
    creationSource: "web",
    role: "user",
    text: "Look",
    attachments: [],
    removedAttachments: [{ key: "hologram:one", kind: "hologram" }],
    streaming: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  expect(message.removedAttachments).toEqual([{ key: "hologram:one", kind: "hologram" }]);
});
