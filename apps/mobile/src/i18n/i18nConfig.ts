import { DEFAULT_LOCALE } from "./locales";

export const I18N_GT_CONFIG = {
  defaultLocale: DEFAULT_LOCALE,
  locales: [DEFAULT_LOCALE],
  loadTranslations: async () => ({}),
  // Loaded catalogs never go stale; GT's default 60 s expiry would only reload the empty catalog.
  cacheExpiryTime: null,
};
