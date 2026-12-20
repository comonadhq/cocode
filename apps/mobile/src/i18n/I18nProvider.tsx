import { GTProvider, initializeGT } from "gt-react-native";
import { use, type ReactNode } from "react";
import { View } from "react-native";

import { FormattingLocaleContext } from "./formattingLocale";
import { I18N_GT_CONFIG } from "./i18nConfig";
import { DEFAULT_LOCALE } from "./locales";

initializeGT(I18N_GT_CONFIG);

export function useLanguagePreference(): string {
  return use(FormattingLocaleContext);
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return (
    <GTProvider locale={DEFAULT_LOCALE} fallback={<View className="flex-1 bg-screen" />}>
      <FormattingLocaleContext value={DEFAULT_LOCALE}>{children}</FormattingLocaleContext>
    </GTProvider>
  );
}
