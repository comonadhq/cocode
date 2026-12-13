import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS, ThreadId } from "@cocode/contracts";
import { renderToString } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { DraftId } from "../../composerDraftStore";
import { MAX_COMPRESSIBLE_SOURCE_BYTES } from "../../lib/imageCompression";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";

type Intake = ReturnType<typeof useComposerAttachmentIntake>;

function intakeWithOneSlot(
  pathResult: "inserted" | "failed" | "unavailable",
  fileStagingLimit = 2 * 1024 ** 3,
) {
  const files: string[] = [];
  const paths: string[] = [];
  const errors: string[] = [];
  const intake = Promise.withResolvers<Intake>();
  function Harness() {
    intake.resolve(
      useComposerAttachmentIntake({
        activeThreadId: ThreadId.make("thread"),
        activePendingProgress: null,
        activePendingIsResponding: false,
        pendingUserInputs: [],
        supportsQuestionAttachments: false,
        isLiteralPendingAnswer: false,
        projectSelectionRequired: false,
        questionAttachmentTarget: null,
        attachmentDraftTarget: DraftId.make("direct-upload"),
        fileStagingLimit,
        promptRef: { current: "" },
        composerImagesRef: { current: [] },
        composerFilesRef: { current: [] },
        composerEditorRef: { current: null },
        isRevertingCheckpointRef: { current: false },
        setThreadError: (_, error) => {
          if (error) errors.push(error);
        },
        countReservedAttachments: () => PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 + files.length,
        addComposerImage: () => [],
        addComposerImagesToDraft: () => [],
        addComposerFilesToDraft: (added) =>
          added.map((file) => {
            files.push(file.name);
            return file.id;
          }),
        removeComposerImageFromDraft: () => {},
        insertAttachmentReferences: () => true,
        createLocalFileFallbackPathResolver: () =>
          pathResult === "unavailable" ? null : (file) => `/local/${file.name}`,
        insertLocalFileFallbackPaths: async (entries) => {
          if (pathResult === "failed") return { insertedCount: 0, failedEntries: entries };
          paths.push(...entries.map((entry) => entry.path));
          return { insertedCount: entries.length, failedEntries: [] };
        },
      }),
    );
    return null;
  }
  renderToString(<Harness />);
  return { intake: intake.promise, files, paths, errors };
}

it.each(["inserted", "failed", "unavailable"] as const)(
  "retains a 2 GiB desktop file when its local path is %s",
  async (result) => {
    const { intake, paths, files, errors } = intakeWithOneSlot(result);
    const archive = new File(["data"], "large.zip", { type: "application/zip" });
    Object.defineProperty(archive, "size", { value: 2 * 1024 ** 3 });
    expect(await (await intake).addComposerAttachments([archive])).toBe(true);
    expect(paths).toEqual(result === "inserted" ? ["/local/large.zip"] : []);
    expect(files).toEqual(result === "inserted" ? [] : ["large.zip"]);
    expect(errors).toEqual([]);
  },
);

it("[control:sync-upload-51627-10a670] stages a saved recording above 50 MiB only on a direct route without local file access", async () => {
  const recording = new File([new Uint8Array(50 * 1024 ** 2 + 1)], "capture.webm", {
    type: "video/webm",
  });
  const direct = intakeWithOneSlot("unavailable");
  expect(await (await direct.intake).addComposerAttachments([recording])).toBe(true);
  expect(direct.files).toEqual(["capture.webm"]);
  expect(direct.errors).toEqual([]);
  const relay = intakeWithOneSlot("unavailable", 50 * 1024 ** 2);
  expect(await (await relay.intake).addComposerAttachments([recording])).toBe(false);
  expect(relay.files).toEqual([]);
  expect(relay.errors).toEqual(["'capture.webm' exceeds the 50 MB attachment limit."]);
});

it("[control:sync-upload-slots] keeps the last slot for a valid file after an image exceeds the compression limit", async () => {
  const { intake, files, errors } = intakeWithOneSlot("unavailable");
  const image = new File(["image"], "huge.png", { type: "image/png" });
  Object.defineProperty(image, "size", { value: MAX_COMPRESSIBLE_SOURCE_BYTES + 1 });
  const text = new File(["text"], "notes.txt", { type: "text/plain" });
  const composer = await intake;
  await composer.addComposerAttachments([image, text]);
  expect(files).toEqual(["notes.txt"]);
  expect(errors).toEqual(["'huge.png' is too large to attach, even after compression."]);
});
