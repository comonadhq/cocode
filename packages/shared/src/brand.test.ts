import { describe, expect, it } from "vite-plus/test";

import { BRAND_ACCENT, BRAND_FONTS, renderBrandThemeCss } from "./brand.ts";

describe("renderBrandThemeCss", () => {
  it("publishes the brand accent and font stacks as CSS variables", () => {
    const css = renderBrandThemeCss();
    expect(css).toContain(`--brand-font-sans: ${BRAND_FONTS.sans};`);
    expect(css).toContain(BRAND_FONTS.mono);
    expect(css).toContain(`--brand-accent: ${BRAND_ACCENT.light};`);
    expect(css).toContain(`--brand-accent-dark: ${BRAND_ACCENT.dark};`);
  });
});
