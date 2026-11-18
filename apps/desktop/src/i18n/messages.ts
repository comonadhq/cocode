import { decodeOptions, gtFallback } from "gt-i18n";

export function m(message: string, variables: Readonly<Record<string, string>> = {}): string {
  const decoded = decodeOptions(message);
  return typeof decoded?.$_source === "string"
    ? gtFallback(decoded.$_source, { ...decoded, $locale: "en" })
    : gtFallback(message, { ...variables, $locale: "en" });
}
