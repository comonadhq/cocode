import { SOURCE_CONTROL_MEDIA_ASSET, type AssetResource } from "@cocode/contracts/assets";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";

import { sourceControlClients } from "../sourceControlClients.ts";

/**
 * Signed URLs change on each mint and reconnect, so a URL-keyed cache misses every time.
 * Content that cannot change caches under its identity, and host files and previews under the
 * revision the server read. Anything else stays keyed by URL.
 */
export function assetImageCacheKey(
  environmentId: EnvironmentId,
  resource: AssetResource,
  fileRevision?: string,
): string | undefined {
  switch (resource._tag) {
    case "attachment":
      return `cocode-attachment:${JSON.stringify([environmentId, resource.attachmentId])}`;
    case "thread-attachment-preview":
      return fileRevision === undefined
        ? undefined
        : `cocode-attachment-preview:${JSON.stringify([
            environmentId,
            resource.threadId,
            resource.key,
            fileRevision,
          ])}`;
    case SOURCE_CONTROL_MEDIA_ASSET: {
      const media = sourceControlClients.mediaUrl(resource.url, resource.host);
      return media?.immutable
        ? `cocode-media:${JSON.stringify([environmentId, media.fetchUrl])}`
        : undefined;
    }
    case "media-file":
    case "workspace-file":
    case "draft-workspace-file":
      return fileRevision === undefined
        ? undefined
        : `cocode-file:${JSON.stringify([
            environmentId,
            resource._tag === "draft-workspace-file" ? resource.cwd : resource.threadId,
            resource.path,
            fileRevision,
          ])}`;
    // A tool can replace the image at its index, and nothing cheap identifies its bytes.
    default:
      return undefined;
  }
}
