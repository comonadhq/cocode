import { describe, expect, it } from "vite-plus/test";

import { BRAND_ACCENT, renderBrandThemeCss } from "./brand.ts";

describe("renderBrandThemeCss", () => {
  it("publishes the brand accent as a CSS variable", () => {
    expect(renderBrandThemeCss()).toContain(`--brand-accent: ${BRAND_ACCENT.light};`);
  });
});
