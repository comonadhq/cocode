import type { AssetResource, EnvironmentId } from "@cocode/contracts";
import type { ImageSource } from "expo-image";

/** Cache immutable attachments by id; signed URLs change on each mint and reconnect. */
export function assetImageSource(
  environmentId: EnvironmentId,
  resource: AssetResource,
  uri: string,
): ImageSource {
  return resource._tag === "attachment"
    ? {
        uri,
        cacheKey: `cocode-attachment:${JSON.stringify([environmentId, resource.attachmentId])}`,
      }
    : { uri };
}
