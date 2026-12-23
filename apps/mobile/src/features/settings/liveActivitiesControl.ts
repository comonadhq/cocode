import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  reportAtomCommandResult,
  settleAsyncResult,
  settlePromise,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type M, msg } from "gt-react-native";

export type LiveActivityStatus = "checking" | "enabled" | "disabled" | "signed-out" | "linking";

export interface LiveActivityBasis {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean | undefined;
  readonly preferencesResult: unknown;
}

export function liveActivityStatusFrom(
  isLoaded: boolean,
  isSignedIn: boolean | undefined,
  preferencesResult: AsyncResult.AsyncResult<{ readonly liveActivitiesEnabled?: boolean }, unknown>,
): LiveActivityStatus {
  if (!isLoaded) return "checking";
  if (!isSignedIn) return "signed-out";
  if (AsyncResult.isFailure(preferencesResult)) return "enabled";
  if (!AsyncResult.isSuccess(preferencesResult)) return "checking";
  return preferencesResult.value.liveActivitiesEnabled === false ? "disabled" : "enabled";
}

export function isLiveActivitySwitchEnabled(input: {
  readonly pushAvailable: boolean;
  readonly status: LiveActivityStatus;
  readonly deviceRegistered: boolean;
}): boolean {
  return (
    input.pushAvailable &&
    (input.status === "enabled" || input.status === "linking") &&
    input.deviceRegistered
  );
}

export function canOfferClearLiveActivityPreference(input: {
  readonly canClearPreference: boolean;
  readonly status: LiveActivityStatus;
  readonly deviceRegistered: boolean;
}): boolean {
  return (
    input.canClearPreference &&
    (input.status === "signed-out" || (input.status === "enabled" && !input.deviceRegistered))
  );
}

export async function runDisableLiveActivities<E>(input: {
  readonly isSignedIn: boolean | undefined;
  readonly getToken: () => Promise<string | null>;
  readonly setStatus: (status: LiveActivityStatus) => void;
  readonly runUpdate: (token: string | null) => Promise<Exit.Exit<boolean, E>>;
  readonly reportPartialEnvironmentUpdate: (error: unknown) => boolean;
  readonly refreshManagedRelayEnvironments: () => void;
  readonly alert: (title: string, message: string) => void;
  readonly unavailableTitle: string;
  readonly partialUpdateTitle: string;
  readonly partialUpdateMessage: string;
  readonly resolveMessage: M;
}): Promise<void> {
  let token: string | null = null;
  if (input.isSignedIn) {
    const tokenResult = await settlePromise(() => input.getToken());
    if (tokenResult._tag === "Failure") {
      input.setStatus("enabled");
      reportAtomCommandResult(tokenResult, {
        label: "live activity disable token lookup",
      });
      return;
    }
    token = tokenResult.value;
  }

  const updateResult = await settleAsyncResult(() => input.runUpdate(token));
  if (updateResult._tag === "Failure") {
    input.setStatus(input.isSignedIn ? "enabled" : "signed-out");
    if (isAtomCommandInterrupted(updateResult)) return;
    const error = squashAtomCommandFailure(updateResult);
    if (input.reportPartialEnvironmentUpdate(error)) return;
    reportAtomCommandResult(updateResult, { label: "live activity disable" });
    input.alert(
      input.unavailableTitle,
      error instanceof Error
        ? (errorDisplayMessage(error, input.resolveMessage) ?? error.message)
        : input.resolveMessage(msg("Could not turn off agent activity updates.")),
    );
    return;
  }
  input.refreshManagedRelayEnvironments();
  input.setStatus("disabled");
  if (updateResult.value) {
    input.alert(input.partialUpdateTitle, input.partialUpdateMessage);
  }
}

export type LiveActivityUpdateEffect<E> = Effect.Effect<boolean, E>;
