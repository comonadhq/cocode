import type { OrchestrationV2MessageMediaSizes } from "@cocode/contracts/orchestrationV2";
import { imageMimeTypeFromBytes } from "@cocode/shared/image";
import { IMAGE_DIMENSIONS_HEADER_BYTES, readImageDimensions } from "@cocode/shared/imageDimensions";
import {
  classifyMarkdownImageSource,
  markdownImageSizeKey,
  viewedImageMarkdownSource,
} from "@cocode/shared/markdownLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { toHostDrivePath } from "../workspace/hostDrivePath.ts";
import {
  HEADER_IMAGE_EXTENSIONS,
  openMediaFile,
  readImageDimensionsFromHeader,
  readMediaFileHeader,
} from "./MediaFile.ts";

// Later images in a reply that embeds more size themselves as their asset URLs arrive.
const MESSAGE_MEDIA_SIZES_MAX = 32;

/** The pixel size of a host image, or null when it is missing or its header gives none. */
const readHostImageSize = Effect.fn("MessageMediaSizes.readHostImageSize")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  // The reader refuses non-canonical paths (`./`, symlinks); asset URLs resolve them first too.
  return yield* toHostDrivePath(filePath).pipe(
    Effect.flatMap((hostPath) => fileSystem.realPath(hostPath)),
    Effect.flatMap(readImageDimensionsFromHeader),
    Effect.orElseSucceed(() => null),
  );
});

const readImageFile = Effect.fn("MessageMediaSizes.readImageFile")(function* (
  hostPath: string,
  maxBytes: number,
) {
  const file = yield* openMediaFile(hostPath);
  if (file === null) return null;
  const size = Number(file.info.size);
  const readsWholeFile = size <= maxBytes;
  const bytes = yield* readMediaFileHeader(
    hostPath,
    file,
    readsWholeFile ? size : IMAGE_DIMENSIONS_HEADER_BYTES,
  );
  const dimensions = readImageDimensions(bytes);
  const mimeType = readsWholeFile && bytes.length === size ? imageMimeTypeFromBytes(bytes) : null;
  const block =
    mimeType === null
      ? null
      : { type: "image", mimeType, data: Buffer.from(bytes).toString("base64") };
  return dimensions === null && block === null ? null : { dimensions, block };
}, Effect.scoped);

/**
 * The image a tool opened, from the path the tool reported: its pixel size, and its bytes as a tool
 * output block when the file is not over `maxBytes`. Null when the file has neither.
 */
export const readViewedImage = Effect.fn("MessageMediaSizes.readViewedImage")(function* (
  viewedPath: string,
  workspaceRoot: string,
  maxBytes: number,
) {
  // The clients' own rule. It refuses network paths, which Windows would sign in to.
  const source = classifyMarkdownImageSource(viewedImageMarkdownSource(viewedPath), workspaceRoot);
  if (source._tag !== "WorkspaceFile") return null;
  const fileSystem = yield* FileSystem.FileSystem;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  return yield* toHostDrivePath(source.path).pipe(
    Effect.flatMap((hostPath) => fileSystem.realPath(hostPath)),
    Effect.flatMap((hostPath) =>
      Effect.flatMap(isServerInternalPath(hostPath), (isInternal) =>
        isInternal ? Effect.succeed(null) : readImageFile(hostPath, maxBytes),
      ),
    ),
    Effect.orElseSucceed(() => null),
  );
});

/**
 * Reads the pixel sizes of the local images a finished message embeds, resolving relative paths
 * the way clients do. Missing or unreadable files are left out.
 */
export const readMessageMediaSizes = Effect.fn("MessageMediaSizes.read")(function* (
  markdown: string,
  workspaceRoot: string,
) {
  const path = yield* Path.Path;
  // Most replies embed no image; only those pay for the chat pipeline's parse.
  if (!/!\[|<img\b/i.test(markdown)) return undefined;
  const { chatMarkdownImageSources } = yield* Effect.promise(
    () => import("@cocode/shared/markdownPipeline"),
  );
  // The renderer's own parse, so escapes, character references and theme variants key as clients see them.
  const files = [...new Set(chatMarkdownImageSources(markdown))]
    .flatMap((destination) => {
      const source = classifyMarkdownImageSource(destination, workspaceRoot);
      return source._tag === "WorkspaceFile" &&
        HEADER_IMAGE_EXTENSIONS.has(path.extname(source.path).toLowerCase())
        ? [{ key: markdownImageSizeKey(destination), path: source.path }]
        : [];
    })
    .slice(0, MESSAGE_MEDIA_SIZES_MAX);
  if (files.length === 0) return undefined;
  const read = yield* Effect.forEach(
    files,
    (file) =>
      readHostImageSize(file.path).pipe(
        Effect.map((size) => (size === null ? [] : [[file.key, size] as const])),
      ),
    { concurrency: 4 },
  );
  const entries = read.flat();
  const sizes: OrchestrationV2MessageMediaSizes | undefined =
    entries.length === 0 ? undefined : Object.fromEntries(entries);
  return sizes;
});
