import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { NodeId, ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@cocode/contracts/chatAttachment";
import type { OrchestrationV2TurnItem } from "@cocode/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { openedOutside, withOpenedImage } from "./openedImages.ts";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

const PNG_3X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_BLOCK = { type: "image", mimeType: "image/png", data: PNG_3X2.toString("base64") };
const now = DateTime.makeUnsafe("2026-12-24T00:00:00.000Z");

const toolItem = (fields: Pick<ToolItem, "toolName"> & Partial<ToolItem>): ToolItem => ({
  id: TurnItemId.make("turn-item:opened"),
  threadId: ThreadId.make("thread:opened"),
  runId: null,
  nodeId: NodeId.make("node:opened"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "dynamic_tool",
  input: {},
  ...fields,
});

const makeFolders = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "opened-images-" });
  const workspace = path.join(directory, "repo");
  yield* fileSystem.makeDirectory(workspace);
  return {
    workspace,
    outside: (name: string) => path.join(directory, name),
    write: (file: string, bytes: Uint8Array) => fileSystem.writeFile(file, bytes),
  };
});

const layerTest = ServerConfig.layerTest(process.cwd(), { prefix: "opened-images-config-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layerTest)("withOpenedImage", (it) => {
  it.effect("adds the image beside what each provider reported", () =>
    Effect.gen(function* () {
      const { outside, workspace, write } = yield* makeFolders;
      const viewedImagePath = outside("shot.png");
      yield* write(viewedImagePath, PNG_3X2);
      const outputWith = (fields: Parameters<typeof toolItem>[0]) =>
        withOpenedImage(toolItem(fields), workspace).pipe(Effect.map((item) => item.output));

      assert.deepEqual(yield* outputWith({ toolName: "view_image", viewedImagePath }), {
        content: [PNG_BLOCK],
      });
      assert.deepEqual(
        yield* outputWith({
          toolName: "image_gen.imagegen",
          output: { status: "completed", savedPath: viewedImagePath },
        }),
        { status: "completed", savedPath: viewedImagePath, content: [PNG_BLOCK] },
      );
      const acpText = { type: "content", content: { type: "text", text: "Read image" } };
      assert.deepEqual(
        yield* outputWith({ toolName: "Read", viewedImagePath, output: [acpText] }),
        { content: [acpText, PNG_BLOCK] },
      );
      assert.deepEqual(
        yield* outputWith({ toolName: "Read", viewedImagePath, output: { content: "Read image" } }),
        { content: [{ type: "text", text: "Read image" }, PNG_BLOCK] },
      );
    }),
  );

  it.effect("leaves the item alone when no image can be read", () =>
    Effect.gen(function* () {
      const { outside, workspace, write } = yield* makeFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.makeDirectory(outside("folder.png"));
      yield* write(outside("notes.png"), Buffer.from("not an image"));
      yield* write(outside("shot.png"), PNG_3X2);

      for (const item of [
        toolItem({ toolName: "view_image", viewedImagePath: outside("missing.png") }),
        toolItem({ toolName: "view_image", viewedImagePath: outside("folder.png") }),
        toolItem({ toolName: "view_image", viewedImagePath: outside("notes.png") }),
        toolItem({
          toolName: "image_gen.imagegen",
          toolSource: { key: "mcp:image_gen", name: "image gen", kind: "integration" },
          output: { savedPath: outside("shot.png") },
        }),
        toolItem({ toolName: "render", output: { savedPath: outside("shot.png") } }),
      ]) {
        assert.strictEqual(yield* withOpenedImage(item, workspace), item);
      }
    }),
  );

  it.effect("never copies the server's own files, also behind a link", () =>
    Effect.gen(function* () {
      const { outside, workspace } = yield* makeFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const wallpapers = path.join(stateDir, ServerConfig.THEME_WALLPAPERS_DIRNAME);
      yield* fileSystem.makeDirectory(wallpapers, { recursive: true });
      yield* fileSystem.writeFile(path.join(wallpapers, "wallpaper.png"), PNG_3X2);
      yield* fileSystem.symlink(path.join(wallpapers, "wallpaper.png"), outside("link.png"));

      for (const viewedImagePath of [path.join(wallpapers, "wallpaper.png"), outside("link.png")]) {
        const item = toolItem({ toolName: "view_image", viewedImagePath });
        assert.strictEqual(yield* withOpenedImage(item, workspace), item);
      }
    }),
  );

  it.effect("copies no file that CoCode already stores", () =>
    Effect.gen(function* () {
      const { workspace } = yield* makeFolders;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { attachmentsDir, browserArtifactsDir } = yield* ServerConfig.ServerConfig;
      const storage = [attachmentsDir, browserArtifactsDir];
      for (const directory of storage) {
        const viewedImagePath = path.join(directory, "stored.png");
        yield* fileSystem.makeDirectory(directory, { recursive: true });
        yield* fileSystem.writeFile(viewedImagePath, PNG_3X2);
        const opened = toolItem({ toolName: "view_image", viewedImagePath });
        const read = toolItem({
          toolName: "Read",
          viewedImagePath,
          output: { content: [PNG_BLOCK] },
        });
        assert.isUndefined((yield* withOpenedImage(opened, workspace)).output);
        assert.isFalse(openedOutside(read, workspace, storage));
        assert.isTrue(openedOutside(read, workspace, []));
      }
    }),
  );

  it.effect("keeps a file at the size limit and only the size of a larger one", () =>
    Effect.gen(function* () {
      const { outside, workspace, write } = yield* makeFolders;
      const atLimit = Buffer.alloc(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
      PNG_3X2.copy(atLimit);
      yield* write(outside("limit.png"), atLimit);
      yield* write(outside("large.png"), Buffer.concat([atLimit, Buffer.alloc(1)]));
      const open = (name: string) =>
        withOpenedImage(
          toolItem({ toolName: "view_image", viewedImagePath: outside(name) }),
          workspace,
        );

      const kept = yield* open("limit.png");
      assert.isTrue(
        JSON.stringify(kept.output) ===
          JSON.stringify({
            content: [{ type: "image", mimeType: "image/png", data: atLimit.toString("base64") }],
          }),
      );
      const large = yield* open("large.png");
      assert.deepEqual(large.viewedImageDimensions, { width: 3, height: 2 });
      assert.isUndefined(large.output);
    }),
  );
});
