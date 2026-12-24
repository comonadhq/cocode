import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react-native";
import { act, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  canOfferClearLiveActivityPreference,
  isLiveActivitySwitchEnabled,
  liveActivityStatusFrom,
  runDisableLiveActivities,
  type LiveActivityStatus,
} from "./liveActivitiesControl";

class SavePreferenceError extends Schema.TaggedError<
  SavePreferenceError,
  { readonly brand: unique symbol }
>()("SavePreferenceError", { message: Schema.String }) {}

it("[control:sync-fix-50702] clears a saved Live Activity preference when registration fails and keeps it available after a failed write", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const subscribers = new Set<() => void>();
  let registrationStatus: "registered" | "failed" = "registered";
  const save = vi
    .fn<
      (patch: {
        readonly liveActivitiesEnabled: boolean;
      }) => Exit.Exit<boolean, SavePreferenceError>
    >()
    .mockReturnValueOnce(Exit.fail(new SavePreferenceError({ message: "Could not save" })))
    .mockReturnValueOnce(Exit.succeed(false));
  const alert = vi.fn();
  const refresh = vi.fn();
  const preferencesResult = AsyncResult.success({ liveActivitiesEnabled: true });

  function LiveActivityHarness() {
    const [statusOverride, setStatusOverride] = useState<LiveActivityStatus | null>(null);
    const status = statusOverride ?? liveActivityStatusFrom(true, true, preferencesResult);
    const deviceRegistered =
      useSyncExternalStore(
        (cb) => {
          subscribers.add(cb);
          return () => subscribers.delete(cb);
        },
        () => registrationStatus,
      ) === "registered";
    const switchOn = isLiveActivitySwitchEnabled({
      pushAvailable: true,
      status,
      deviceRegistered,
    });
    const showClear = canOfferClearLiveActivityPreference({
      canClearPreference: true,
      status,
      deviceRegistered,
    });
    const onDisable = async () => {
      setStatusOverride("linking");
      await runDisableLiveActivities({
        isSignedIn: true,
        getToken: async () => null,
        setStatus: setStatusOverride,
        runUpdate: async () => save({ liveActivitiesEnabled: false }),
        reportPartialEnvironmentUpdate: () => false,
        refreshManagedRelayEnvironments: refresh,
        alert,
        unavailableTitle: "Live Activities unavailable",
        partialUpdateTitle: "Some environments need an update",
        partialUpdateMessage:
          "The device preference was saved. Update older environment servers to apply the setting there.",
        resolveMessage: mSource,
      });
    };
    return (
      <>
        <input id="bolt.circle" type="checkbox" checked={switchOn} readOnly />
        {showClear ? <button onClick={() => void onDisable()} /> : null}
      </>
    );
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  const action = () => container.querySelector("button");
  const enabled = () =>
    container.querySelector<HTMLInputElement>('input[id="bolt.circle"]')?.checked;
  try {
    act(() => root.render(<LiveActivityHarness />));
    expect(enabled()).toBe(true);
    expect(action()).toBeNull();
    registrationStatus = "failed";
    act(() => {
      for (const notify of subscribers) notify();
    });
    expect(enabled()).toBe(false);
    expect(action()).not.toBeNull();
    using report = vi.spyOn(console, "warn").mockImplementation(() => {});
    await act(async () => {
      action()?.click();
    });
    expect(report).toHaveBeenCalledWith(
      "[atom-command] live activity disable failed",
      expect.anything(),
    );
    expect(alert).toHaveBeenCalledWith("Live Activities unavailable", "Could not save");
    expect(action()).not.toBeNull();
    await act(async () => {
      action()?.click();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ liveActivitiesEnabled: false });
    expect(action()).toBeNull();
    expect(enabled()).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
