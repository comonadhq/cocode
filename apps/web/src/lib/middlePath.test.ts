import { describe, expect, it } from "vite-plus/test";

import { middleTruncatePath } from "./middlePath";

describe("middleTruncatePath", () => {
  it("keeps three segments or fewer", () => {
    expect(middleTruncatePath("src/App.tsx")).toBe("src/App.tsx");
    expect(middleTruncatePath("apps/web/src")).toBe("apps/web/src");
  });

  it("keeps the first segment and the last two", () => {
    expect(middleTruncatePath("apps/web/src/components/chat/ChatComposer.tsx")).toBe(
      "apps/…/chat/ChatComposer.tsx",
    );
  });

  it("keeps a leading slash and windows separators", () => {
    expect(middleTruncatePath("/Users/dev/project/apps/web/src/main.tsx")).toBe(
      "/Users/…/src/main.tsx",
    );
    expect(middleTruncatePath("C:\\repo\\apps\\web\\src\\main.tsx")).toBe("C:\\…\\src\\main.tsx");
  });
});
