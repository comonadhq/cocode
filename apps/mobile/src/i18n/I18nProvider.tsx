import { GTProvider } from "gt-react-native";
import { use, type ReactNode } from "react";
import { View } from "react-native";

import { FormattingLocaleContext } from "./formattingLocale";
import { DEFAULT_LOCALE } from "./locales";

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
