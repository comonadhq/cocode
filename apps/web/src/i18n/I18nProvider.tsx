import { GTProvider, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { DEFAULT_LOCALE } from "./locales";

const sourceTranslations = { [DEFAULT_LOCALE]: {} };

export function useFormattingLocale(): string | undefined {
  const locale = useLocale();
  return locale === DEFAULT_LOCALE ? undefined : locale;
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return (
    <GTProvider locale={DEFAULT_LOCALE} translations={sourceTranslations}>
      {children}
    </GTProvider>
  );
}
