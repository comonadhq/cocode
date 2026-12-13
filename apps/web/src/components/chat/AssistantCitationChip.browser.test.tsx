import { type AssistantCitation, EnvironmentId, MessageId, ThreadId } from "@cocode/contracts";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@cocode/shared/assistantCitations";
import { createRef, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import "~/index.css";
import { act, render } from "../../../test/render";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { ComposerContextActionsContext } from "../composerContextActions";
import { chooseAudioDestination } from "../../speech/voiceConsent";
import { HiddenThreadContext } from "./backgroundThread";
import { GlobalVoiceInputIndicator } from "./GlobalVoiceInputIndicator";

const mocks = vi.hoisted(() => ({
  observeSource: vi.fn(),
  dispose: vi.fn(),
  speechAvailable: false,
  transcribeCalls: 0,
  transcript: null as Promise<string> | null,
}));
const environment = vi.hoisted(() => ({
  environmentId: "environment",
  serverConfig: {
    environment: { capabilities: { voiceTranscription: true, cloudVoiceTranscription: false } },
  },
}));
const preparedConnection = vi.hoisted(() => ({
  environmentId: "environment",
  label: "environment",
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: () => true,
  readPreparedConnection: ((environmentId: string | null) =>
    environmentId === preparedConnection.environmentId ? preparedConnection : null) as never,
  useEnvironmentScope: () => true,
  usePreparedConnection: ((environmentId: string | null) =>
    environmentId === preparedConnection.environmentId
      ? Option.some(preparedConnection)
      : Option.none()) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === environment.environmentId ? environment : null) as never,
}));
vi.mock(import("../../speech/runEnvironmentSpeech"), () => ({
  runEnvironmentSpeech: Effect.runPromise as never,
}));
vi.mock(import("@cocode/client-runtime/voice-input"), async (importOriginal) => ({
  ...(await importOriginal()),
  getEnvironmentSpeechStatus: (() =>
    Effect.succeed({
      supported: true,
      state: "ready",
      modelId: "test-model",
      model: "Test",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "auto",
      benchmarkTier: "accelerated",
      modelUnloadTimeout: "min_15",
      gpuDevices: [],
    })) as never,
}));
vi.mock(import("../../speech/browserVoiceInput"), () => ({
  createAppleSpeechVoiceInputPlatform: vi.fn() as never,
  createBrowserVoiceInputPlatform: (() => ({
    recorder: {
      uri: "blob:recording",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({
        locale: "en",
        transcribe: async () => {
          mocks.transcribeCalls += 1;
          return mocks.transcript ?? "dictated comment";
        },
      }),
    },
    cancelRecording() {},
    deleteRecording() {},
  })) as never,
}));
vi.mock(import("./AssistantCitationSource"), async (importOriginal) => ({
  ...(await importOriginal()),
  observeAssistantCitationCommentSource: mocks.observeSource,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => vi.fn(),
  Link: (({ children }: { children: ReactNode }) => <a>{children}</a>) as never,
}));
vi.mock(import("~/speech/useTextFieldSpeech"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    useTextFieldSpeech: function useTextFieldSpeech(
      input: Parameters<typeof original.useTextFieldSpeech>[0],
    ) {
      const speech = original.useTextFieldSpeech(input);
      const [open, setOpen] = useState(false);
      if (!mocks.speechAvailable) return speech;
      return {
        ...speech,
        available: true,
        start: async () => setOpen(true),
        setup: { ...speech.setup, open, setOpen },
      };
    },
  };
});

import { AssistantCitationChip } from "./AssistantCitationChip";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};

// The mocked source observer is shared, so every test starts by resetting it.
function setup(speechAvailable = false) {
  mocks.speechAvailable = speechAvailable;
  mocks.observeSource.mockReset().mockReturnValue(mocks.dispose);
  mocks.dispose.mockClear();
  mocks.transcript = null;
  const source = document.createElement("p");
  source.textContent = "hello";
  document.body.append(source);
  const range = document.createRange();
  range.selectNodeContents(source);
  const sourceAnchor = { source, range, viewport: document.body } as AssistantCitationSourceAnchor;
  return { sourceAnchor, [Symbol.dispose]: () => source.remove() };
}

function mount(
  sourceAnchor: AssistantCitationSourceAnchor | undefined,
  onSave: () => boolean,
  chipCitation: AssistantCitation = citation,
) {
  function Composer() {
    const [open, setOpen] = useState(true);
    return (
      <AssistantCitationChip
        citation={chipCitation}
        commentEditor={{ open, sourceAnchor, onOpenChange: setOpen, onSave }}
      />
    );
  }
  return render(
    <>
      <Composer />
      <button type="button">Outside</button>
    </>,
  );
}

const textarea = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on selected text"]');

async function typeComment(value: string) {
  const input = textarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function removeSource() {
  const { onUnavailable } = mocks.observeSource.mock.lastCall![0];
  await act(async () => onUnavailable());
}

async function clickButton(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(button, `button ${label}`).toBeDefined();
  await act(async () => button!.click());
}

describe("citation comment source disappearance", () => {
  it("[control:sync-fix-52780] detaches a clipped quote and keeps its comment editable", async () => {
    using source = setup();
    const { sourceAnchor } = source;
    const box = sourceAnchor.range.getBoundingClientRect();
    using bounds = vi
      .spyOn(sourceAnchor.viewport, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, box.top - 4, 500, 100));
    const onSave = vi.fn(() => true);
    await using _screen = await mount(sourceAnchor, onSave);
    await typeComment("Keep typing");
    expect(mocks.dispose).not.toHaveBeenCalled();
    bounds.mockReturnValue(new DOMRect(0, box.bottom + 1, 500, 100));
    await act(() => {
      sourceAnchor.viewport.dispatchEvent(new Event("scroll"));
    });
    expect(mocks.dispose).toHaveBeenCalledOnce();
    const field = page.getByRole("textbox", { name: "Comment on selected text" });
    await expect.element(field).toBeVisible();
    await expect.element(field).toHaveValue("Keep typing");
    expect(onSave).not.toHaveBeenCalled();
  });
  it("keeps a draft open and unsaved when the cited row unmounts mid-typing", async () => {
    using source = setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave);
    await typeComment("if it's a good bug rep");
    await removeSource();

    expect(onSave).not.toHaveBeenCalled();
    expect(textarea()?.value).toBe("if it's a good bug rep");

    await typeComment("if it's a good bug report");
    await clickButton("Save");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("if it's a good bug report");
  });
});

it("keeps a citation draft while its voice setup dialog opens and closes", async () => {
  using source = setup(true);
  const onSave = vi.fn(() => true);
  await using _screen = await mount(source.sourceAnchor, onSave);
  const field = page.getByRole("textbox", { name: "Comment on selected text" });
  await userEvent.fill(field, "Keep this draft");
  await userEvent.click(page.getByRole("button", { name: "Start voice input", exact: true }));
  await expect.element(page.getByRole("dialog", { name: "Set up voice input" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
  await expect.element(field).toHaveValue("Keep this draft");
  expect(onSave).not.toHaveBeenCalled();
});

it("[control:sync-cite-51578-8af39c] confirms before discarding a citation and restores the selected text", async () => {
  using source = setup();
  const onSave = vi.fn(() => true);
  await using _screen = await mount(source.sourceAnchor, onSave);
  const field = page.getByRole("textbox", { name: "Comment on selected text" });
  const draft = "Check the second source";
  await userEvent.fill(field, draft);
  const input = textarea();
  if (!input) throw new Error("The comment field is missing");
  input.setSelectionRange(2, 8);
  await userEvent.keyboard("{Escape}");
  await expect.element(field).toHaveValue(draft);
  const keep = page.getByRole("button", { name: "Keep editing" });
  await expect.element(keep).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).toHaveFocus();
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 8]);
  await clickButton("Cancel");
  await keep.click();
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue(draft);
  await clickButton("Cancel");
  await clickButton("Discard");
  await expect.element(field).not.toBeInTheDocument();
  expect(onSave).not.toHaveBeenCalled();
});

describe("citation comment voice persistence across thread switches", () => {
  const composerActions = {
    environmentId: EnvironmentId.make("environment"),
    expandImage: () => {},
    expandVideo: () => {},
    openFile: () => {},
    openMention: () => {},
    openPullRequest: () => {},
  };

  function allowAudio() {
    chooseAudioDestination({ kind: "environment", environmentId: citation.environmentId });
    return { [Symbol.dispose]: () => chooseAudioDestination(null) };
  }

  function deferTranscript() {
    const { promise, resolve } = Promise.withResolvers<string>();
    mocks.transcript = promise;
    return async (text: string) => {
      await act(async () => {
        resolve(text);
        await promise;
      });
    };
  }

  async function startDictation() {
    const start = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Start voice input"]',
    );
    if (!start) throw new Error("Missing start button");
    await act(async () => start.click());
    await vi.waitFor(() =>
      expect(document.querySelector('button[aria-label="Stop voice input"]')).not.toBeNull(),
    );
  }

  async function stopDictation() {
    const finish = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop voice input"]',
    );
    if (!finish) throw new Error("Missing finish button");
    await act(async () => finish.click());
  }

  function CitationVoiceHarness({
    activeThread,
    hidden = false,
    storedPrompts,
    editorRef,
  }: {
    activeThread: string;
    hidden?: boolean;
    storedPrompts: Record<string, string>;
    editorRef: React.RefObject<ComposerPromptEditorHandle | null>;
  }) {
    const [prompts, setPrompts] = useState(storedPrompts);
    const updatePrompt = (key: string, nextPrompt: string) => {
      storedPrompts[key] = nextPrompt;
      setPrompts((current) => ({ ...current, [key]: nextPrompt }));
    };
    return (
      <>
        <GlobalVoiceInputIndicator />
        <div role="dialog">
          <button type="button">Outside</button>
        </div>
        <HiddenThreadContext value={hidden}>
          <ComposerContextActionsContext value={composerActions}>
            <ComposerPromptEditorTiptap
              draftKey={activeThread}
              editorRef={editorRef}
              value={prompts[activeThread] ?? ""}
              cursor={0}
              contextRecords={new Map()}
              skills={[]}
              disabled={false}
              placeholder=""
              onChange={(next) => updatePrompt(activeThread, next)}
              onCitationDraftSave={(replacedValue, savedValue, savedDraftKey) => {
                if (storedPrompts[savedDraftKey] === replacedValue) {
                  updatePrompt(savedDraftKey, savedValue);
                }
              }}
              citationVoiceDraft={{
                label: "Thread A",
                readPrompt: () => storedPrompts[activeThread] ?? null,
                commitPrompt: (nextPrompt) => updatePrompt(activeThread, nextPrompt),
                open: () => {},
              }}
              onPaste={() => {}}
            />
          </ComposerContextActionsContext>
        </HiddenThreadContext>
      </>
    );
  }

  it("[control:sync-fix-52134] preserves an in-flight citation comment transcript on thread A after switching to thread B", async () => {
    using source = setup();
    using _audio = allowAudio();
    const finishTranscript = deferTranscript();
    const initialPrompt = `See ${serializeAssistantCitation(citation)} `;
    const storedPrompts: Record<string, string> = {
      "thread-a": initialPrompt,
      "thread-b": "Thread B draft",
    };
    const editorRef = createRef<ComposerPromptEditorHandle>();

    await using screen = await render(
      <CitationVoiceHarness
        activeThread="thread-a"
        storedPrompts={storedPrompts}
        editorRef={editorRef}
      />,
    );
    await act(async () =>
      editorRef.current?.requestCitationComment({
        previousValue: "See ",
        value: initialPrompt,
        citationStart: "See ".length,
        sourceAnchor: source.sourceAnchor,
        insertedSpaces: { before: false, after: true },
      }),
    );
    await typeComment("Prefix");
    await startDictation();
    await stopDictation();

    await screen.rerender(
      <CitationVoiceHarness
        activeThread="thread-b"
        storedPrompts={storedPrompts}
        editorRef={editorRef}
      />,
    );
    expect(textarea()).toBeNull();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Thread A"));

    await finishTranscript("dictated comment");
    await vi.waitFor(() =>
      expect(storedPrompts["thread-a"]).toBe(
        `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "Prefix dictated comment"))} `,
      ),
    );
    expect(storedPrompts["thread-b"]).toBe("Thread B draft");
  });

  it("[control:sync-fix-52134-hidden] saves typed text and keeps transcribing when a KeepAlive thread hides, while Cancel and Escape discard dictation", async () => {
    using source = setup();
    using _audio = allowAudio();
    const finishFirst = deferTranscript();
    const initialPrompt = `See ${serializeAssistantCitation(citation)} `;
    const storedPrompts: Record<string, string> = {
      "thread-keepalive": initialPrompt,
    };
    const editorRef = createRef<ComposerPromptEditorHandle>();
    const expectedSaved = `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "Prefix saved in background"))} `;

    await using screen = await render(
      <CitationVoiceHarness
        activeThread="thread-keepalive"
        hidden={false}
        storedPrompts={storedPrompts}
        editorRef={editorRef}
      />,
    );
    await act(async () =>
      editorRef.current?.requestCitationComment({
        previousValue: "See ",
        value: initialPrompt,
        citationStart: "See ".length,
        sourceAnchor: source.sourceAnchor,
        insertedSpaces: { before: false, after: true },
      }),
    );
    await typeComment("Prefix");
    await startDictation();
    await stopDictation();

    await screen.rerender(
      <CitationVoiceHarness
        activeThread="thread-keepalive"
        hidden
        storedPrompts={storedPrompts}
        editorRef={editorRef}
      />,
    );
    expect(textarea()).toBeNull();
    await finishFirst("saved in background");
    await vi.waitFor(() => expect(storedPrompts["thread-keepalive"]).toBe(expectedSaved));

    const finishCancelled = deferTranscript();
    await screen.rerender(
      <CitationVoiceHarness
        activeThread="thread-keepalive"
        hidden={false}
        storedPrompts={storedPrompts}
        editorRef={editorRef}
      />,
    );
    const editTrigger = document.querySelector<HTMLButtonElement>(
      'button[data-citation-comment-trigger="true"]',
    );
    if (!editTrigger) throw new Error("Missing edit control");
    await act(async () => editTrigger.click());
    expect(textarea()?.value).toBe("Prefix saved in background");
    await startDictation();
    await stopDictation();
    await clickButton("Cancel");
    expect(textarea()).toBeNull();
    await finishCancelled("must not be written");
    expect(storedPrompts["thread-keepalive"]).toBe(expectedSaved);

    const finishEscaped = deferTranscript();
    await act(async () => editTrigger.click());
    await startDictation();
    const outsideButton = [...document.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "Outside",
    );
    if (!outsideButton) throw new Error("Missing dismiss control");
    await act(async () => {
      outsideButton.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      outsideButton.focus();
    });
    await act(async () => {
      outsideButton.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(textarea()).toBeNull();
    await finishEscaped("must not be written after escape");
    expect(storedPrompts["thread-keepalive"]).toBe(expectedSaved);
  });
});
