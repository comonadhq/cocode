import { describe, expect, it } from "vite-plus/test";

import { applyMiddleTruncatedPaths, middleTruncatePath } from "./middlePath";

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

  it("shortens titles inside the container shadow root", () => {
    const attrs = new Map<string, string>();
    const title = {
      textContent: "apps/web/src/components/chat/ChatComposer.tsx",
      title: "",
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => {
        attrs.set(name, value);
      },
    };
    const host = {
      shadowRoot: {
        querySelectorAll: () => [title],
      },
      querySelectorAll: () => [],
    };

    applyMiddleTruncatedPaths(host as unknown as ParentNode);

    expect(title.textContent).toBe("apps/…/chat/ChatComposer.tsx");
    expect(title.getAttribute("aria-label")).toBe("apps/web/src/components/chat/ChatComposer.tsx");
    expect(title.title).toBe("apps/web/src/components/chat/ChatComposer.tsx");
  });

  it("keeps a leading slash and windows separators", () => {
    expect(middleTruncatePath("/Users/dev/project/apps/web/src/main.tsx")).toBe(
      "/Users/…/src/main.tsx",
    );
    expect(middleTruncatePath("C:\\repo\\apps\\web\\src\\main.tsx")).toBe("C:\\…\\src\\main.tsx");
  });
});
