import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { HomeWidget } from "@cocode/contracts/homeWidget";
import { msg } from "gt-react-native";
import { Platform } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import type { MessageResolver } from "../i18n/messages";

/**
 * Guides the user through adding an agent-authored widget to their Home Screen.
 */
export function addHomeWidgetToHomeScreen(
  m: MessageResolver,
  _environmentId: EnvironmentId,
  widget: HomeWidget,
): void {
  const title = widget.title;
  Dialog.alert(
    m(msg("Add to Home Screen")),
    Platform.OS === "android"
      ? m(
          msg`Touch and hold an empty spot on your Home Screen, tap Widgets, and add Custom Widget from CoCode. Then choose “${{ title }}”.`,
        )
      : m(
          msg`Touch and hold an empty spot on your Home Screen, tap Edit, then Add Widget. Search for CoCode and add Custom Widget. Then touch and hold it, tap Edit Widget, and choose “${{ title }}”.`,
        ),
    [{ text: m(msg("OK")), style: "cancel" }],
  );
}
