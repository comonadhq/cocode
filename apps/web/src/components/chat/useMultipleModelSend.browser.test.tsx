import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ChatFileAttachment,
} from "@cocode/contracts";
import { useImperativeHandle, type RefObject } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { snapshotComposerSend } from "../ChatView.logic";
import { composerDraftContentChanged } from "./composerSend.logic";
import { useMultipleModelSend } from "./useMultipleModelSend";

const startTurn = vi.hoisted(() => vi.fn());

vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => startTurn,
}));

type Send = ReturnType<typeof useMultipleModelSend>;
const environmentId = EnvironmentId.make("fanout-env");
const threadId = ThreadId.make("fanout-thread");
const createdAt = "2026-11-17T12:00:00.000Z";

function Harness(props: { readonly target: DraftId; readonly sendRef: RefObject<Send | null> }) {
  const send = useMultipleModelSend({
    environmentId,
    routeThreadKey: props.target,
    currentRouteThreadKeyRef: { current: props.target },
    draftId: props.target,
    composerDraftTarget: props.target,
    composerRef: { current: null },
    promptRef: { current: "before" },
    runtimeMode: "full-access",
    startFromOrigin: false,
    worktreeRepositories: undefined,
    resetLocalDispatch: () => {},
    setThreadError: () => {},
  });
  useImperativeHandle(props.sendRef, () => send);
  return null;
}

it.each([
  { edit: false, expectedModels: ["gpt-5.4", "claude-opus-4-6"] },
  { edit: true, expectedModels: [] },
])(
  "shares the refreshed file across models unless the draft changed ($edit)",
  async ({ edit, expectedModels }) => {
    startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
    const target = DraftId.make(edit ? "fanout-edited" : "fanout-ready");
    const sendRef: { current: Send | null } = { current: null };
    await using _screen = await render(<Harness target={target} sendRef={sendRef} />);
    const store = useComposerDraftStore.getState();
    const file = new File(["notes"], "notes.pdf", { type: "application/pdf" });
    const attachment = {
      type: "file" as const,
      id: "local-file",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    store.setPrompt(target, "before");
    store.addFiles(target, [attachment]);
    const before = store.getComposerDraft(target);
    const retained: ChatFileAttachment = {
      type: "file",
      id: "renewed-upload",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
    };
    const ready = Promise.withResolvers<ChatFileAttachment[]>();
    const send = sendRef.current;
    if (send === null) throw new Error("Composer did not mount");
    try {
      const selections = [
        { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" },
      ];
      const pending = send({
        threadId,
        project: {
          environmentId,
          id: ProjectId.make("fanout-project"),
          title: "Example",
          workspaceRoot: "/workspace/example",
          defaultModelSelection: null,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
        },
        branch: "main",
        selections,
        targets: selections.map((selection) => ({ selection, text: "before" })),
        sendSnapshot: snapshotComposerSend({
          prompt: "before",
          images: [],
          files: [attachment],
          terminalContexts: [],
          sendableTerminalContexts: [],
          previewAnnotations: [],
          reviewComments: [],
          threadContexts: [],
          environmentContexts: [],
          replyTo: null,
        }),
        createdAt,
        attachmentsPromise: ready.promise,
        usesAttachmentUploads: true,
        readFileBlockReason: () => null,
        buildOutgoingMessageContext: () => undefined,
        isCurrentSend: () => true,
        draftChangedDuringPreparation: () =>
          composerDraftContentChanged(before, store.getComposerDraft(target)),
      });
      store.setFileUpload(target, attachment.id, environmentId, retained.id);
      if (edit) store.setPrompt(target, "newer");
      ready.resolve([retained]);
      await pending;
      expect(startTurn.mock.calls.map(([call]) => call.input.modelSelection.model)).toEqual(
        expectedModels,
      );
      for (const [call] of startTurn.mock.calls) {
        expect(call.input.message.attachments).toEqual([retained]);
      }
      expect(store.getComposerDraft(target)?.prompt ?? "").toBe(edit ? "newer" : "");
    } finally {
      store.clearComposerContent(target);
    }
  },
);
