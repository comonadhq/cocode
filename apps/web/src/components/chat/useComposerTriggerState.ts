import { useRef, useState } from "react";

import { composerStateAtPromptEnd, type ComposerTrigger } from "../../composer-logic";

const isSameTrigger = (a: ComposerTrigger | null, b: ComposerTrigger | null) =>
  a !== null && b !== null && a.kind === b.kind && a.rangeStart === b.rangeStart;

interface TriggerSession {
  readonly key: string;
  readonly startTrigger: ComposerTrigger | null;
}

interface TriggerChoice {
  readonly session: TriggerSession;
  readonly active: ComposerTrigger | null;
  readonly dismissed: ComposerTrigger | null;
}

const startSession = (key: string, text: string, literalText: boolean): TriggerSession => ({
  key,
  startTrigger: composerStateAtPromptEnd(text, literalText).trigger,
});

/** Edits open suggestions unless Escape dismissed the trigger; caret moves only close, resets can open. */
export function useComposerTriggerState(
  sessionKey: string,
  sessionText: string,
  literalText: boolean,
) {
  const [session, setSession] = useState(() => startSession(sessionKey, sessionText, literalText));
  if (session.key !== sessionKey) {
    setSession(startSession(sessionKey, sessionText, literalText));
  }
  const [shown, setShown] = useState<Pick<TriggerChoice, "session" | "active"> | null>(null);
  // Key handlers read this before React commits the state.
  const latestRef = useRef<TriggerChoice | null>(null);

  const latest = (): TriggerChoice => {
    const choice = latestRef.current;
    return choice?.session === session
      ? choice
      : { session, active: session.startTrigger, dismissed: null };
  };

  const choose = (active: ComposerTrigger | null, dismissed: ComposerTrigger | null) => {
    latestRef.current = { session, active, dismissed };
    setShown((previous) =>
      previous?.session === session && previous.active === active ? previous : { session, active },
    );
  };

  /** The trigger at the caret when its menu is the open one, otherwise null. */
  const resolveTrigger = (candidate: ComposerTrigger | null) =>
    isSameTrigger(latest().active, candidate) ? candidate : null;

  /** After a text edit, with the trigger at the caret. */
  const setTrigger = (candidate: ComposerTrigger | null) => {
    const { dismissed } = latest();
    if (isSameTrigger(dismissed, candidate)) {
      choose(null, dismissed);
      return;
    }
    choose(candidate, null);
  };

  /** After the caret moved without an edit, with the trigger at the caret. */
  const followCaret = (candidate: ComposerTrigger | null) => {
    const { dismissed } = latest();
    choose(resolveTrigger(candidate), isSameTrigger(dismissed, candidate) ? dismissed : null);
  };

  const dismissTrigger = (candidate: ComposerTrigger | null) => {
    choose(null, candidate);
  };

  const resetTrigger = (candidate: ComposerTrigger | null) => {
    choose(candidate, null);
  };

  const trigger = shown?.session === session ? shown.active : session.startTrigger;

  return { trigger, setTrigger, followCaret, resolveTrigger, dismissTrigger, resetTrigger };
}
