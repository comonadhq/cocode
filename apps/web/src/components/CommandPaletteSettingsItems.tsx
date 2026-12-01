import { RegistryContext } from "@effect/atom-react";
import { SharedContextPage } from "@cocode/client-runtime/relay";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { SettingsIcon } from "lucide-react";
import { useContext } from "react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { settingsForThisPlatform, SETTINGS_SECTION_LABELS } from "./settings/settingsSearch";
import {
  currentSharedContextSessionKey,
  requestSharedContextFocus,
} from "./settings/sharedContext/sharedContextFocus";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";

const NO_SETTINGS_ITEMS: ReadonlyArray<CommandPaletteActionItem> = [];

/**
 * Every setting as a palette row, so settings get the palette's word starts and typo
 * tolerance. Its own hook so the compiler keeps the rows across keystrokes.
 */
export function useCommandPaletteSettingsItems(
  searching: boolean,
): ReadonlyArray<CommandPaletteActionItem> {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  if (!searching) return NO_SETTINGS_ITEMS;
  return settingsForThisPlatform(availableSettingsSearchItems).map((item) => ({
    kind: "action",
    value: `setting:${item.id}`,
    searchTerms: [item.title, SETTINGS_SECTION_LABELS[item.to], ...(item.searchTerms ?? [])],
    title: item.title,
    description: `Settings · ${SETTINGS_SECTION_LABELS[item.to]}`,
    ...(item.secondary ? { secondary: true } : {}),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      const targetId = item.targetId ?? item.id;
      if (item.to === "/settings/shared-context") {
        const focus = SharedContextPage.sectionForTargetId(targetId);
        if (focus !== null) {
          requestSharedContextFocus(
            { ...focus, sessionKey: currentSharedContextSessionKey(registry) },
            registry,
          );
        }
        await navigate({
          to: item.to,
          hash: "",
          replace: pathname === item.to,
          hashScrollIntoView: false,
        });
        return;
      }
      await navigate({
        to: item.to,
        hash: targetId,
        replace: pathname === item.to,
        hashScrollIntoView: false,
      });
    },
  }));
}
