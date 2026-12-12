import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import {
  useRetainedVoiceInputSession,
  useVoiceInputSessionActivity,
  useVoiceInputSessionSnapshot,
  useVoiceOwnerPresented,
} from "../../speech/voiceInputSession";
import { Button } from "../ui/button";
import { ComposerSpeechControls } from "./ComposerSpeechButton";
import { VoiceLevelLine } from "./VoiceLevelLine";

export function GlobalVoiceInputIndicator({ hidden = false }: { hidden?: boolean }) {
  const session = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { state, target } = useVoiceInputSessionSnapshot(session);
  const presented = useVoiceOwnerPresented(target?.ownerKey ?? null);
  const show = session && target?.persistent && state.phase !== "idle" && !hidden && !presented;
  const { levels } = useVoiceInputSessionActivity(show ? session : null, target?.ownerKey ?? null);
  if (!show) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
      <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-popover p-0.5 shadow-lg/5 [-webkit-app-region:no-drag]">
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          disabled={!target.open}
          onClick={() => target.open?.()}
          className="min-w-0 shrink"
        >
          <span className="truncate">{target.label ?? "Untitled thread"}</span>
        </Button>
        {state.phase === "recording" ? (
          <VoiceLevelLine
            revision={levels}
            history={session.getLevelHistory()}
            className="h-4 w-16 shrink-0 text-foreground"
          />
        ) : null}
        <ComposerSpeechControls
          state={state}
          onStart={() => void session.start(target)}
          onStop={() => void session.stop()}
          onCancel={() => session.cancel()}
          onSkipPostProcessing={() => session.skipPostProcessing()}
        />
      </div>
    </div>
  );
}
