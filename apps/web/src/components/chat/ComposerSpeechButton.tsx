import type { VoiceInputState } from "@cocode/client-runtime/voice-input";
import { MicIcon, XIcon } from "lucide-react";
import { createContext, use, type PointerEvent } from "react";

import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VoiceInputPill } from "./VoiceInputPill";
import { cn } from "~/lib/utils";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  SILENT_LEVEL_HISTORY,
  useRetainedVoiceInputSession,
  useVoiceInputSessionActivity,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const keepFocus = (event: PointerEvent) => event.preventDefault();

export function speechStatus(state: VoiceInputState): string | null {
  switch (state.phase) {
    case "idle":
      return null;
    case "error":
      return state.error ?? "Voice input failed";
    case "preparing":
      return "Starting…";
    case "recording":
      return "Recording";
    case "transcribing":
      return "Transcribing…";
    case "post-processing":
      return "Cleaning up…";
  }
}

function StopGlyph(props: { tone?: "destructive" | "current" }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className={props.tone === "current" ? "size-3" : "size-3 text-destructive"}
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

type SpeechControlsProps = {
  state: VoiceInputState;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  size?: "default" | "compact" | undefined;
  joined?: boolean | undefined;
  floatingStatus?: boolean | undefined;
  onStart(): void;
  onStop(): void;
};

export const ComposerFilledPillContext = createContext(false);

const FILLED_PILL_SLOT_CLASS_NAME =
  "flex size-9 shrink-0 items-center justify-center rounded-full text-current outline-none transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-white/16 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:size-8 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4";

function ComposerSpeechButton(props: SpeechControlsProps) {
  const inFilledPill = use(ComposerFilledPillContext);
  const { phase } = props.state;
  const recording = phase === "recording";
  const idle = phase === "idle" || phase === "error";
  const label = idle
    ? "Start voice input"
    : recording
      ? "Stop voice input"
      : (speechStatus(props.state) ?? "");
  const showsShortcut = (idle || recording) && props.shortcutLabel;
  const onClick = () => {
    if (recording) props.onStop();
    else if (idle && !props.disabled) props.onStart();
  };

  return (
    <SharedTooltipTrigger
      render={
        inFilledPill ? (
          <button
            type="button"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={!idle && !recording ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={keepFocus}
            onClick={onClick}
            className={FILLED_PILL_SLOT_CLASS_NAME}
          />
        ) : (
          <Button
            type="button"
            size={props.joined ? "icon-sm-pill" : props.size === "compact" ? "icon-xs" : "icon-sm"}
            variant="ghost"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={!idle && !recording ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={keepFocus}
            onClick={onClick}
            className="shrink-0"
          />
        )
      }
      label={
        <>
          <div>
            {label}
            {showsShortcut ? ` (${props.shortcutLabel})` : ""}
          </div>
          {recording ? <div>Esc discards the recording</div> : null}
        </>
      }
    >
      {idle ? (
        <MicIcon />
      ) : recording ? (
        <StopGlyph tone={inFilledPill ? "current" : "destructive"} />
      ) : (
        <Spinner aria-hidden size="sm" />
      )}
    </SharedTooltipTrigger>
  );
}

export function ComposerSpeechControls(
  props: SpeechControlsProps & { onCancel(): void; onSkipPostProcessing(): void },
) {
  const active = props.state.phase !== "idle" && props.state.phase !== "error";
  const cancel = active ? (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size={props.size === "compact" ? "icon-xs" : "icon-sm-pill"}
          variant="ghost"
          aria-label="Cancel voice input"
          onPointerDown={keepFocus}
          onClick={props.onCancel}
          className="shrink-0"
        />
      }
      label="Cancel voice input (Esc)"
    >
      <XIcon />
    </SharedTooltipTrigger>
  ) : null;
  if (props.floatingStatus)
    return (
      <>
        {cancel}
        <ComposerSpeechButton {...props} />
      </>
    );
  if (props.state.phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  return (
    <>
      {cancel}
      {props.state.phase !== "post-processing" ? null : (
        <Button
          type="button"
          size={props.size === "compact" ? "xs" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          Skip
        </Button>
      )}
      <ComposerSpeechButton {...props} />
    </>
  );
}

export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  size?: "row" | "pill" | "compact";
}) {
  const session = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { levels } = useVoiceInputSessionActivity(session, props.ownerKey);
  return (
    <VoiceLevelLine
      revision={levels}
      history={session?.getLevelHistory() ?? SILENT_LEVEL_HISTORY}
      fadeEdges
      className={cn(
        "text-foreground",
        props.size === "pill"
          ? "h-5 w-40 shrink-0"
          : props.size === "compact"
            ? "h-5 min-w-6 flex-1"
            : "h-8 w-full",
        !props.live && "opacity-50",
      )}
    />
  );
}

export function ComposerDictationLevelPill(props: { ownerKey: string; live: boolean }) {
  return (
    <div className="rounded-full bg-popover shadow-lg">
      <VoiceInputPill>
        <span className="flex items-center px-3">
          <ComposerDictationLevel size="pill" ownerKey={props.ownerKey} live={props.live} />
        </span>
      </VoiceInputPill>
    </div>
  );
}

export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  disabled?: boolean;
  onStart(): void;
  onCancel(): void;
  onSkipPostProcessing(): void;
}) {
  const { phase } = props.state;
  const content =
    phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {speechStatus(props.state)}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          Skip
        </Button>
      </VoiceInputPill>
    ) : null;
  return content ? <div className="rounded-full bg-popover shadow-lg">{content}</div> : null;
}
