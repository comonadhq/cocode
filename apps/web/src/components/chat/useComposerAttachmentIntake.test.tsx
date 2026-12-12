import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS, ThreadId } from "@cocode/contracts";
import { renderToString } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { useComposerAttachmentIntake } from "./useComposerAttachmentIntake";

type Intake = ReturnType<typeof useComposerAttachmentIntake>;

function intakeWithOneSlot(pathResult: "inserted" | "failed" | "unavailable") {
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
        attachmentTargetKey: "direct-upload",
        fileStagingLimit: 2 * 1024 ** 3,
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
