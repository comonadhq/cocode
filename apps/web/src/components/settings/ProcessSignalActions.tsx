import type { ServerProcessSignal } from "@cocode/contracts";

import { InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function ProcessSignalActions({
  disabled,
  onSignal,
}: {
  disabled: boolean;
  onSignal: (signal: ServerProcessSignal) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <SharedTooltipTrigger
        render={
          <InlineButton
            disabled={disabled}
            aria-label="Send SIGINT"
            tone="muted"
            onClick={() => onSignal("SIGINT")}
          >
            INT
          </InlineButton>
        }
        label="Send SIGINT"
      />
      <SharedTooltipTrigger
        render={
          <InlineButton
            disabled={disabled}
            aria-label="Send SIGKILL"
            tone="destructive"
            onClick={() => onSignal("SIGKILL")}
          >
            KILL
          </InlineButton>
        }
        label="Send SIGKILL"
      />
    </div>
  );
}
