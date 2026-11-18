import { initializeGTSPA } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

export function initializeI18n(): void {
  void initializeGTSPA({
    defaultLocale: DEFAULT_LOCALE,
    locales: [DEFAULT_LOCALE],
    locale: DEFAULT_LOCALE,
    loadTranslations: async () => ({}),
  });
}
