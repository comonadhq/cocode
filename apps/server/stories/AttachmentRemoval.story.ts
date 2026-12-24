import { describe, it } from "@effect/vitest";
import { ChatAttachmentId, ChatFileAttachment } from "@cocode/contracts/chatAttachment";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Attachment Removal", () => {
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const claudeModel = {
    instanceId: ProviderInstanceId.make("claude"),
    model: "claude-sonnet-4-6",
  };
  const story = Story.make({
    name: "attachment-removal",
    defaultModel: codexModel,
    providers: {
      codex: { driver: "codex" },
      claude: { driver: "claudeAgent", scriptOpenSession: true },
    },
  });
  const { codex, claude } = story.providers;
  const recording = ChatFileAttachment.make({
    type: "file",
    id: ChatAttachmentId.make("voice-note-12345678-1234-1234-1234-123456789abc"),
    name: "recording.wav",
    mimeType: "audio/wav",
    sizeBytes: 1,
  });
  const key = `attachment:${recording.id}` as const;

  it.effect(
    "a turn that got the file of a failed turn keeps it, and the next turn starts without it",
    () => {
      const t1 = Thread.ref("removed-after-limit");
      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.send(t1, "Transcribe this", { attachments: [recording] })),
        Story.turnStarts(t1, "Transcribe this", { provider: codex }),
        Story.emit(
          Provider.turnFailed(t1, { message: "429 Too Many Requests", class: "usage_limit" }),
        ),

        Story.when(Thread.switchProvider(t1, claudeModel)),
        Story.when(Thread.send(t1, "continue")),
        Story.call(codex.unloadThread, { threadId: t1 }),
        Story.succeed(codex.unloadThread),
        Story.call(claude.openSession, { threadId: t1 }),
        Story.runs(t1, ["failed", "starting"]),
        Story.when(Thread.removeAttachment(t1, key)),
        Story.rejected("OrchestratorAttachmentInUseError", /An agent is using this now/),
        Story.succeed(claude.openSession),
        Story.call(claude.startTurn, {
          threadId: t1,
          text: /continue$/,
          attachments: ["recording.wav"],
        }),
        Story.succeed(claude.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.when(Thread.removeAttachment(t1, key)),
        Story.rejected("OrchestratorAttachmentInUseError", /An agent is using this now/),
        Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),

        Story.when(Thread.removeAttachment(t1, key)),
        Story.when(Thread.send(t1, "retry")),
        Story.call(claude.startTurn, { threadId: t1, text: /retry$/, attachments: [] }),
        Story.succeed(claude.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["failed", "interrupted", "completed"]),
      );
    },
  );

  it.effect("a stopped command that never got to the provider continues with its last file", () => {
    const t1 = Thread.ref("stopped-command");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "/logout", { attachments: [recording] })),
      Story.call(codex.startTurn, { threadId: t1, attachments: ["recording.wav"] }),
      Story.succeed(codex.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
      Story.when(Thread.removeAttachment(t1, key)),
      Story.rejected(
        "OrchestratorAttachmentInUseError",
        /This message did not reach the agent yet/,
      ),

      Story.when(Thread.continue(t1)),
      Story.call(codex.startTurn, { threadId: t1, attachments: ["recording.wav"] }),
      Story.succeed(codex.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(Thread.removeAttachment(t1, key)),
      Story.rejected("OrchestratorAttachmentInUseError", /An agent is using this now/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["interrupted", "completed"]),
    );
  });

  it.effect("a continued command keeps each file of the stopped turn until it ends", () => {
    const t1 = Thread.ref("continued");
    const notes = ChatFileAttachment.make({
      type: "file",
      id: ChatAttachmentId.make("notes-12345678-1234-1234-1234-123456789abd"),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
    });
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "/transcribe", { attachments: [recording, notes] })),
      Story.turnStarts(t1, "/transcribe", { provider: codex }),
      Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
      Story.when(Thread.continue(t1)),
      Story.call(codex.startTurn, { threadId: t1, attachments: ["recording.wav", "notes.txt"] }),
      Story.succeed(codex.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(Thread.removeAttachment(t1, key)),
      Story.rejected("OrchestratorAttachmentInUseError", /An agent is using this now/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.removeAttachment(t1, key)),
      Story.runs(t1, ["interrupted", "completed"]),
    );
  });

  it.effect("a turn that got the path of a pasted text keeps the file until it ends", () => {
    const t1 = Thread.ref("pasted-text");
    const log = ChatFileAttachment.make({
      type: "file",
      id: ChatAttachmentId.make("log-12345678-1234-1234-1234-123456789abe"),
      name: "pasted-text.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      source: { _tag: "pasted-text" },
    });
    const logKey = `attachment:${log.id}` as const;
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "Read the log", { attachments: [log] })),
      Story.turnStarts(t1, "Read the log", { provider: codex }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.switchProvider(t1, claudeModel)),
      Story.when(Thread.send(t1, "Read it again")),
      Story.call(codex.unloadThread, { threadId: t1 }),
      Story.succeed(codex.unloadThread),
      Story.call(claude.openSession, { threadId: t1 }),
      Story.succeed(claude.openSession),
      Story.call(claude.startTurn, {
        threadId: t1,
        text: new RegExp(`Pasted text: .*${log.id}`),
        attachments: [],
      }),
      Story.succeed(claude.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.when(Thread.removeAttachment(t1, logKey)),
      Story.rejected("OrchestratorAttachmentInUseError", /An agent is using this now/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.removeAttachment(t1, logKey)),
      Story.runs(t1, ["completed", "completed"]),
    );
  });

  it.effect("a queued message starts without the file that a person deleted", () => {
    const t1 = Thread.ref("removed-from-queue");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "Then transcribe this", { attachments: [recording] })),
      Story.when(Thread.removeAttachment(t1, key)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.call(codex.startTurn, {
        threadId: t1,
        text: "Then transcribe this",
        attachments: [],
      }),
      Story.succeed(codex.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed"]),
    );
  });
});
