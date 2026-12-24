import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@cocode/contracts/chatAttachment";
import type { OrchestrationV2TurnItem } from "@cocode/contracts/orchestrationV2";
import {
  classifyMarkdownImageSource,
  viewedImageMarkdownSource,
} from "@cocode/shared/markdownLinks";
import { workspaceRelativeFilePath } from "@cocode/shared/path";
import { toolOutputImages } from "@cocode/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { readViewedImage } from "../assets/MessageMediaSizes.ts";
import * as ServerConfig from "../config.ts";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

const CODEX_IMAGE_GENERATION_TOOL = "image_gen.imagegen";

/** The image a tool opened or made, by the provider's own report. */
export function openedImagePath(item: OrchestrationV2TurnItem): string | undefined {
  if (item.type !== "dynamic_tool") return undefined;
  if (item.viewedImagePath !== undefined) return item.viewedImagePath;
  // Only an MCP tool has a source, and a remote server must not choose a file to read.
  return item.toolName === CODEX_IMAGE_GENERATION_TOOL &&
    item.toolSource === undefined &&
    Predicate.isObject(item.output) &&
    typeof item.output.savedPath === "string"
    ? item.output.savedPath
    : undefined;
}

/** Whether the opened file can go away: it is in no project, and CoCode does not store it. */
export function openedOutside(
  item: OrchestrationV2TurnItem,
  workspaceRoot: string | undefined,
  storageDirs: ReadonlyArray<string>,
): boolean {
  const openedPath = openedImagePath(item);
  if (openedPath === undefined || workspaceRoot === undefined) return false;
  const source = classifyMarkdownImageSource(viewedImageMarkdownSource(openedPath), workspaceRoot);
  return (
    source._tag !== "WorkspaceFile" ||
    [workspaceRoot, ...storageDirs].every(
      (directory) => workspaceRelativeFilePath(source.path, directory) === null,
    )
  );
}

export const storageDirsOf = ({
  attachmentsDir,
  browserArtifactsDir,
}: Pick<ServerConfig.ServerConfig["Service"], "attachmentsDir" | "browserArtifactsDir">) => [
  attachmentsDir,
  browserArtifactsDir,
];

function blocksOf(content: unknown): ReadonlyArray<unknown> {
  if (content === undefined || content === null) return [];
  if (Array.isArray(content)) return content;
  return typeof content === "string" ? [{ type: "text", text: content }] : [content];
}

const withImageBlock = (output: unknown, block: unknown) =>
  Predicate.isObject(output)
    ? { ...output, content: [...blocksOf(output.content), block] }
    : { content: [...blocksOf(output), block] };

/** Adds what the server reads from the opened file: its pixel size, and its bytes if the row needs them. */
export const withOpenedImage = Effect.fn("openedImages.withOpenedImage")(function* (
  item: ToolItem,
  workspaceRoot: string,
) {
  const openedPath = openedImagePath(item);
  if (openedPath === undefined) return item;
  const storageDirs = storageDirsOf(yield* ServerConfig.ServerConfig);
  const needsBytes =
    openedOutside(item, workspaceRoot, storageDirs) &&
    !toolOutputImages(item.output).some((image) => image.data !== undefined);
  const image = yield* readViewedImage(
    openedPath,
    workspaceRoot,
    needsBytes ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : 0,
  );
  if (image === null) return item;
  return {
    ...item,
    ...(item.viewedImagePath === undefined || image.dimensions === null
      ? {}
      : { viewedImageDimensions: image.dimensions }),
    ...(image.block === null ? {} : { output: withImageBlock(item.output, image.block) }),
  };
});
