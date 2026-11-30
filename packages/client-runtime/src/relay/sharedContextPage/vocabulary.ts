import type { WorkScopeId } from "@cocode/contracts/sharedContext";
import type { SharedContextAccountData } from "../sharedContextState.ts";

interface Term {
  readonly term: string;
  readonly explainer: string;
}

export const VOCABULARY = {
  sharedContext: {
    term: "Shared context",
    explainer: "Selected memories and plans that your agents can read across devices.",
  },
  dayDream: {
    term: "Day dream",
    explainer: "A scheduled pass that turns recent captures into memory suggestions.",
  },
  topic: {
    term: "Topic",
    explainer: "A line of work inside a project, such as one thread's branch.",
  },
  memory: {
    term: "Memory",
    explainer: "A fact your agents read. Day dream suggests it, or you write it.",
  },
  yourMemory: { term: "Your memory", explainer: "A memory you wrote. It wins over suggestions." },
  suggestion: { term: "Suggestion", explainer: "A Day dream result that waits for your review." },
  capture: {
    term: "Capture",
    explainer: "Saving a linked project's thread history to your account archive.",
  },
  briefDelivery: {
    term: "Brief delivery",
    explainer: "Threads and tasks that get a shared context brief at the start of a turn.",
  },
} as const satisfies Record<string, Term>;

export const THREAD_CAPTURE_COPY = {
  toggle: "Save this thread to shared context",
  off: "New messages stay out of shared context once your devices sync. Saved history stays until you delete it.",
  unconfirmed: "Upload is paused. This environment has not confirmed that local capture stopped.",
  guest: "Guests in this shared thread get no personal memories.",
  unlink: "Memories from this project stay. Delete them under Devices and sync, History.",
} as const;

export function topicLabel(data: SharedContextAccountData, id: WorkScopeId): string | null {
  const chosen = data.overview.controls.workScopeSelections?.find(
    (item) => item.workScopeId === id && item.label !== undefined,
  )?.label;
  if (chosen !== undefined) return chosen;
  for (const record of data.records) {
    if (record.body._tag === "working-snapshot" && record.body.workScope.workScopeId === id) {
      return record.body.workScope.label;
    }
  }
  return null;
}
