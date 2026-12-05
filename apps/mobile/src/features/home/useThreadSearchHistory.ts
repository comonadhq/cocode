import { useAtomValue } from "@effect/atom-react";
import { rememberSearchQuery } from "@cocode/client-runtime/search-query-history";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useCallback } from "react";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useRememberThreadSearch() {
  const save = useAtomCommand(saveMobilePreferences);
  return useCallback(
    (query: string) => {
      const value = query.trim();
      if (value.length === 0) return;
      void save({
        transform: (current) => ({
          threadSearchHistory: rememberSearchQuery(current.threadSearchHistory ?? [], value),
        }),
      });
    },
    [save],
  );
}

export function useThreadSearchHistory(onRecall: (query: string) => void, onClear: () => void) {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const queries = AsyncResult.isSuccess(preferences)
    ? (preferences.value.threadSearchHistory ?? [])
    : [];
  const save = useAtomCommand(saveMobilePreferences);
  const remember = useRememberThreadSearch();
  const menu: AppBarMenu | null =
    queries.length === 0
      ? null
      : {
          title: gt("Recent searches"),
          icon: "clock",
          items: [
            ...queries.map((query) => ({
              id: `search:${query}`,
              title: query,
              onPress: () => onRecall(query),
            })),
            {
              id: "clear-search-history",
              title: gt("Clear search history"),
              onPress: () => {
                onClear();
                void save({ threadSearchHistory: [] });
              },
            },
          ],
        };
  return { remember, menu };
}
