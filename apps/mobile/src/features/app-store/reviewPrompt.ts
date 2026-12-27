import { createReviewPrompt } from "@cocode/client-runtime/app-store";
import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Platform } from "react-native";
import * as StoreReview from "expo-store-review";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

export const reviewPrompt = createReviewPrompt({
  load: () => {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    return AsyncResult.isSuccess(preferences)
      ? (preferences.value.reviewPrompt ?? null)
      : undefined;
  },
  save: (history) => {
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { reviewPrompt: history });
  },
  requestReview: async () => {
    if (Platform.OS === "ios" && (await StoreReview.isAvailableAsync()))
      await StoreReview.requestReview();
  },
});
