import type { VoiceInputPhase, VoiceInputState } from "@cocode/client-runtime/voice-input";

type VoiceComposerPresentation = {
  readonly statusLabel: string | null;
};

export function resolveVoiceComposerPresentation(
  state: VoiceInputState,
): VoiceComposerPresentation {
  switch (state.phase) {
    case "idle":
      return {
        statusLabel: null,
      };
    case "error":
      return {
        statusLabel: state.error,
      };
    case "preparing":
      return {
        statusLabel: "Preparing",
      };
    case "recording":
      return {
        statusLabel: "Recording",
      };
    case "transcribing":
    case "post-processing":
      return {
        statusLabel: "Transcribing",
      };
  }
}

export function resolvePendingDictationSend(input: {
  readonly phase: VoiceInputPhase;
  readonly committed: boolean;
  readonly sameOwner: boolean;
}): "wait" | "send" | "clear" {
  if (!input.sameOwner || input.phase === "error") return "clear";
  if (input.phase !== "idle") return "wait";
  return input.committed ? "send" : "clear";
}
