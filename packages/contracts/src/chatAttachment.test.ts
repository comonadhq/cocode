import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AttachmentCreateUploadUrlInput, AgentAttachmentCreateUploadUrlInput } from "./assets.ts";
import {
  AgentChatFileAttachment,
  ChatAttachment,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "./chatAttachment.ts";

const decodeAttachment = Schema.decodeUnknownEffect(ChatAttachment);
const encodeAttachment = Schema.encodeEffect(ChatAttachment);
const isUpload = Schema.is(AttachmentCreateUploadUrlInput);
const isAttachment = Schema.is(ChatAttachment);
const isAgentUpload = Schema.is(AgentAttachmentCreateUploadUrlInput);
const isAgentFile = Schema.is(AgentChatFileAttachment);
const decodeLegacyFile = Schema.decodeUnknownEffect(AgentChatFileAttachment);

it.effect("tolerates attachment types from newer builds", () =>
  Effect.gen(function* () {
    const attachment = yield* decodeAttachment({
      type: "somethingnew",
      id: "thread-1-00000000-0000-4000-8000-000000000003-glb",
      name: "scene.glb",
      mimeType: "model/gltf-binary",
      sizeBytes: 12,
    });
    assert.strictEqual(attachment.type, "somethingnew");
  }),
);

it.effect("preserves direct file sizes while older readers see at most 50 MiB", () =>
  Effect.gen(function* () {
    const directLimit = 2 * 1024 ** 3;
    for (const sizeBytes of [
      PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1,
      PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      directLimit,
      directLimit + 1,
    ]) {
      const upload = {
        type: "file",
        name: "archive.zip",
        mimeType: "application/zip",
        sizeBytes,
      } as const;
      const file = { ...upload, id: "thread-1-00000000-0000-4000-8000-000000000004-zip" };
      const ordinary = sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES;
      assert.strictEqual(isUpload(upload), sizeBytes <= directLimit);
      assert.strictEqual(isAttachment(file), sizeBytes <= directLimit);
      if (sizeBytes > directLimit) continue;
      const wire = yield* encodeAttachment(file);
      assert.deepStrictEqual(
        wire,
        ordinary
          ? file
          : { ...file, sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, fullSizeBytes: sizeBytes },
      );
      assert.deepStrictEqual(yield* decodeAttachment(wire), file);
      assert.strictEqual(isAgentUpload(upload), ordinary);
      assert.strictEqual(isAgentFile(file), ordinary);
      assert.deepStrictEqual(yield* decodeLegacyFile(wire), {
        ...file,
        sizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
      });
    }
  }),
);
