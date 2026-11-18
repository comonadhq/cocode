import { EnvironmentId } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";

import { resolveMarkdownImageDisplaySize } from "../features/threads/markdownImageSize";
import { rememberDraftImageSize, rememberSentImageSize, sentImageSize } from "./sentImageHandoff";

it("[control:selected-image-size] keeps sent size across draft and stored media", () => {
  const environment = EnvironmentId.make("image-environment");
  const draftId = "first-draft";
  const mediaKey = "image-environment:thread:message:0";
  const measured = { width: 640, height: 960, url: "file:///fixture/photo.png" };
  rememberDraftImageSize(environment, draftId, measured);

  const pending = sentImageSize(environment, mediaKey, draftId);
  expect(pending).toEqual({ width: 640, height: 960 });
  if (pending === undefined) throw new Error("The pending image has no dimensions");
  expect(
    resolveMarkdownImageDisplaySize({
      sourceWidth: pending.width,
      sourceHeight: pending.height,
      availableWidth: 360,
    }),
  ).toEqual({ width: 320, height: 480 });

  rememberSentImageSize(environment, mediaKey, draftId, measured);
  expect(
    sentImageSize(EnvironmentId.make("another-environment"), mediaKey, draftId),
  ).toBeUndefined();
  expect(sentImageSize(environment, mediaKey, "replacement")).toBeUndefined();
  expect(sentImageSize(environment, mediaKey)).toEqual(pending);
  rememberSentImageSize(environment, mediaKey, draftId, { width: 0, height: 1 });
  expect(sentImageSize(environment, mediaKey)).toEqual(pending);
});
