import { assetImageCacheKey } from "@cocode/client-runtime/state/asset-image-cache-key";
import type { AssetResource } from "@cocode/contracts/assets";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { assetImageSource } from "./assetImageSource";

const environmentId = EnvironmentId.make("environment-1");

describe("assetImageSource", () => {
  it("caches an attachment under one key across re-signed URLs", () => {
    const resource = { _tag: "attachment", attachmentId: "thread-1-photo.jpg" } as const;
    const first = assetImageSource(
      environmentId,
      resource,
      "https://host/api/assets/token-a/p.jpg",
    );
    const second = assetImageSource(
      environmentId,
      resource,
      "https://host/api/assets/token-b/p.jpg",
    );

    expect(first.cacheKey).toBeDefined();
    expect(second).toStrictEqual({
      uri: "https://host/api/assets/token-b/p.jpg",
      cacheKey: first.cacheKey,
    });
    expect(
      assetImageSource(EnvironmentId.make("environment-2"), resource, "https://other/p.jpg")
        .cacheKey,
    ).not.toBe(first.cacheKey);
  });

  it("keys a preview by its picture and the revision of the original, and by URL when that is gone", () => {
    const preview = {
      _tag: "thread-attachment-preview",
      threadId: ThreadId.make("thread-1"),
      key: "shown-image:0a1b2c3d4e5f6071:message-1",
    } as const;
    const keyOf = (resource: AssetResource, revision?: string, environment = environmentId) =>
      assetImageCacheKey(environment, resource, revision);
    const first = keyOf(preview, "1000");

    expect(first).toBeDefined();
    expect(keyOf(preview, "1000")).toBe(first);
    expect(
      new Set([
        first,
        keyOf(preview, "2000"),
        keyOf({ ...preview, key: "attachment:photo" }, "1000"),
        keyOf({ ...preview, threadId: ThreadId.make("thread-2") }, "1000"),
        keyOf(preview, "1000", EnvironmentId.make("environment-2")),
      ]).size,
    ).toBe(5);
    expect(keyOf(preview)).toBeUndefined();
  });

  it("keys host files by the revision the server read, and by URL without one", () => {
    const resource = {
      _tag: "media-file",
      threadId: ThreadId.make("thread-1"),
      path: "docs/shot.png",
    } as const;
    const first = assetImageSource(
      environmentId,
      resource,
      "https://host/api/assets/token-a/shot.png",
      "1:2:5:1000:1000",
    );

    expect(first.cacheKey).toBeDefined();
    expect(
      assetImageSource(
        environmentId,
        resource,
        "https://host/api/assets/token-b/shot.png",
        "1:2:5:1000:1000",
      ),
    ).toStrictEqual({ uri: "https://host/api/assets/token-b/shot.png", cacheKey: first.cacheKey });
    expect(assetImageCacheKey(environmentId, resource, "1:2:5:2000:2000")).not.toBe(first.cacheKey);
    expect(
      assetImageCacheKey(environmentId, { ...resource, path: "docs/other.png" }, "1:2:5:1000:1000"),
    ).not.toBe(first.cacheKey);
    expect(
      assetImageCacheKey(EnvironmentId.make("environment-2"), resource, "1:2:5:1000:1000"),
    ).not.toBe(first.cacheKey);
    expect(
      assetImageSource(
        environmentId,
        { _tag: "draft-workspace-file", cwd: "/repo", path: "logo.png" },
        "https://host/api/assets/token-a/logo.png",
      ),
    ).toStrictEqual({ uri: "https://host/api/assets/token-a/logo.png" });
  });
});
