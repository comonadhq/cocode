import type { SharedContextFlow } from "@cocode/client-runtime/relay";

export interface ActiveRow {
  readonly intent: SharedContextFlow.Intent;
  readonly row: string;
}

export interface Controls {
  readonly busyRow: string | null;
  readonly locked: boolean;
  readonly onIntent: (intent: SharedContextFlow.Intent, row: string) => void;
}

export function pageControls(input: {
  readonly active: ActiveRow | null;
  readonly flow: Pick<SharedContextFlow.FlowState, "pending" | "step">;
  readonly refreshing: boolean;
  readonly run: (active: ActiveRow) => void;
}): { readonly active: ActiveRow | null; readonly controls: Controls } {
  const working = input.flow.pending || input.flow.step !== null || input.refreshing;
  const active = working ? input.active : null;
  return {
    active,
    controls: {
      busyRow: active?.row ?? null,
      locked: input.flow.pending,
      onIntent: (intent, row) => {
        if (!input.flow.pending) input.run({ intent, row });
      },
    },
  };
}

export function rowControls(controls: Controls, row: string) {
  const busy = controls.busyRow === row;
  return {
    busy,
    disabled: busy || controls.locked,
    onIntent: (intent: SharedContextFlow.Intent) => controls.onIntent(intent, row),
  };
}
