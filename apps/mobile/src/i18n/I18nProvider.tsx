import { GTProvider, initializeGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import { DEFAULT_LOCALE } from "./locales";

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [DEFAULT_LOCALE],
  loadTranslations: async () => ({}),
  // Loaded catalogs never go stale; GT's default 60 s expiry would only reload the empty catalog.
  cacheExpiryTime: null,
});

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return (
    <GTProvider locale={DEFAULT_LOCALE} fallback={<View className="flex-1 bg-screen" />}>
      {children}
    </GTProvider>
  );
}
