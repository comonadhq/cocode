import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type AssistantCitation } from "@cocode/contracts";
import { use, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { isMacPlatform } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { citationCommentAction } from "./assistantCitationCommentActions";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { ComposerDictationLevel } from "./ComposerSpeechButton";
import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import type { VoiceInputPersistentDraft } from "~/speech/useEnvironmentSpeechInput";
import { textDirection } from "~/textDirection";

import { ComposerContextActionsContext } from "../composerContextActions";
import { Button } from "../ui/button";

export type AssistantCitationCommentEditorHandle = {
  cancelDictation: () => void;
  confirmDiscard: () => void;
  finish: (settle: (comment: string) => void) => boolean;
};

export type AssistantCitationSpeechTarget = {
  readonly ownerKey: string;
  readonly label?: string | null | undefined;
  readonly persistentDraft?: VoiceInputPersistentDraft | undefined;
};

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  speechTarget,
  onSubmit,
  onSubmitAndSend,
  onCancel,
  onDraftChange,
  editorRef,
}: {
  citation: AssistantCitation;
  speechTarget?: AssistantCitationSpeechTarget | undefined;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
}) {
  const [comment, setComment] = useState(citation.comment ?? "");
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const localInputRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = inputRef ?? localInputRef;
  const { environmentId, projectId } = use(ComposerContextActionsContext);
  const updateComment = (text: string) => {
    setComment(text);
    onDraftChange?.(text);
  };
  const speech = useTextFieldSpeech({
    environmentId: environmentId ?? citation.environmentId,
    projectId,
    label: speechTarget?.label,
    persistentDraft: speechTarget?.persistentDraft,
    ownerKey:
      speechTarget?.ownerKey ??
      JSON.stringify([
        "citation",
        environmentId,
        citation.threadId,
        citation.messageId,
        citation.start,
        citation.end,
      ]),
    text: comment,
    textareaRef,
    onTextChange: updateComment,
  });
  const confirmDiscard = () => {
    flushSync(() => setConfirmingDiscard(true));
    keepEditingRef.current?.focus();
  };
  const discard = () => {
    speech.cancel();
    onCancel();
  };
  const cancel = () => {
    const dismissal = resolveAssistantCitationCommentDismissal({
      draft: comment,
      savedComment: citation.comment,
      reason: "escape-key",
    });
    if (dismissal.kind === "confirm-discard") confirmDiscard();
    else discard();
  };
  const keepEditing = () => {
    flushSync(() => setConfirmingDiscard(false));
    textareaRef.current?.focus();
  };
  useImperativeHandle(editorRef, () => ({
    confirmDiscard,
    cancelDictation: speech.cancel,
    finish: (settle) => {
      if (!speech.blocksSubmission || speech.preparing) return false;
      speech.submitAfterDictation((text) => {
        if (textareaRef.current?.isConnected) settle(text);
      });
      return true;
    },
  }));
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const canSend = onSubmitAndSend !== undefined && !commentTooLong;
  const submitDisabled = speech.preparing || (commentTooLong && !speech.blocksSubmission);
  const sendShortcut = isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  const submit = (action: "save" | "send") => {
    const save = action === "send" && onSubmitAndSend ? onSubmitAndSend : onSubmit;
    speech.submitAfterDictation((text) => {
      if (textareaRef.current && text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) save(text);
    });
  };

  return (
    <div
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (confirmingDiscard) keepEditing();
          else if (speech.state.phase !== "idle") speech.cancel();
          else cancel();
        }
      }}
    >
      <TextFieldDictationCover speech={speech} inset="flush">
        <textarea
          ref={textareaRef}
          readOnly={speech.freezesEditor}
          aria-label="Comment on selected text"
          aria-description={
            canSend
              ? "Enter to save. Command or Control with Enter to save and send. Shift with Enter for a new line."
              : "Enter to save. Shift with Enter for a new line."
          }
          aria-invalid={commentTooLong || undefined}
          placeholder="Add an optional comment..."
          rows={2}
          dir={textDirection(comment)}
          className="field-sizing-content block max-h-40 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          value={comment}
          onChange={(event) => {
            setConfirmingDiscard(false);
            updateComment(event.currentTarget.value);
          }}
          onPointerDown={() => setConfirmingDiscard(false)}
          onFocus={() => {
            if (confirmingDiscard) keepEditingRef.current?.focus();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const action = citationCommentAction(event, canSend);
            if (action === null) return;
            event.preventDefault();
            if (!submitDisabled) submit(action);
          }}
        />
      </TextFieldDictationCover>
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          Comments can contain up to {ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString()}{" "}
          characters.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        {speech.draftHadText &&
        (speech.state.phase === "recording" || speech.state.phase === "transcribing") ? (
          <ComposerDictationLevel
            ownerKey={speech.ownerKey}
            live={speech.state.phase === "recording"}
            size="compact"
          />
        ) : null}
        <TextFieldSpeechControls speech={speech} />
        {confirmingDiscard ? (
          <>
            <p role="status" className="me-auto text-xs text-muted-foreground">
              Discard your comment?
            </p>
            <Button variant="destructive-outline" size="xs" onClick={discard}>
              Discard
            </Button>
            <Button ref={keepEditingRef} size="xs" onClick={keepEditing}>
              Keep editing
            </Button>
          </>
        ) : (
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost-muted"
              size="xs"
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              Cancel
            </Button>
            <SharedTooltipTrigger
              label="Save to composer (↵)"
              render={
                <Button
                  size="xs"
                  disabled={submitDisabled}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => submit("save")}
                />
              }
            >
              {commentTooLong ? "Shorten comment" : "Save"}
              {canSend ? (
                <span aria-hidden="true" className="hidden text-primary-foreground/70 sm:inline">
                  ↵
                </span>
              ) : null}
            </SharedTooltipTrigger>
            {canSend ? (
              <SharedTooltipTrigger
                label={`Save and send (${sendShortcut})`}
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={submitDisabled}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => submit("send")}
                  />
                }
              >
                Send
                <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">
                  {sendShortcut}
                </span>
              </SharedTooltipTrigger>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
