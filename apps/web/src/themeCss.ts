import type { ThemeCssFields } from "@cocode/contracts";
import { parseThemeCss } from "@cocode/shared/themeCss";
import type { ThemeAppearance } from "@cocode/shared/themePalettes";

let applied:
  | Readonly<{
      document: Document;
      common: string | undefined;
      light: string | undefined;
      dark: string | undefined;
      appearance: ThemeAppearance;
      sheets: ReadonlyArray<CSSStyleSheet>;
    }>
  | undefined;

export function applyThemeCss(
  theme: ThemeCssFields | undefined,
  appearance: ThemeAppearance,
): void {
  if (typeof CSSStyleSheet === "undefined" || document.adoptedStyleSheets === undefined) return;
  const common = theme?.css;
  const light = theme?.cssVariants?.light;
  const dark = theme?.cssVariants?.dark;
  const previous = applied?.document === document ? applied : undefined;
  if (
    previous &&
    previous.common === common &&
    previous.light === light &&
    previous.dark === dark &&
    previous.appearance === appearance
  ) {
    return;
  }

  const sheets: CSSStyleSheet[] = [];
  if (theme !== undefined && parseThemeCss(theme) !== null) {
    for (const content of [common, appearance === "light" ? light : dark]) {
      if (!content) continue;
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(content);
      sheets.push(sheet);
    }
  }
  document.adoptedStyleSheets = [
    ...document.adoptedStyleSheets.filter((sheet) => !previous?.sheets.includes(sheet)),
    ...sheets,
  ];
  applied = { document, common, light, dark, appearance, sheets };
  for (const listener of themeCssListeners) listener();
}

const themeCssListeners = new Set<() => void>();

export function readAppliedThemeCss(): string {
  return (
    applied?.sheets
      .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
      .join("\n") ?? ""
  );
}

export function subscribeThemeCss(listener: () => void): () => void {
  themeCssListeners.add(listener);
  return () => themeCssListeners.delete(listener);
}
