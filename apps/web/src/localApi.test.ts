import { expect, it, vi } from "vite-plus/test";
import { createLocalApi } from "./localApi";

it("[control:sync-welcome-51777] reports a blocked sign-in page and removes the opener before following an allowed link", async () => {
  const url = "https://example.invalid/sign-in";
  const link = { href: "", rel: "", click: vi.fn() };
  const opened = {
    opener: {},
    document: { createElement: () => link, body: { append: vi.fn() } },
  };
  const open = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce(opened);
  vi.stubGlobal("window", { open });
  try {
    const { shell } = createLocalApi();
    await expect(shell.openExternal(url)).rejects.toThrow("Unable to open link.");
    await shell.openExternal(url);
    expect(opened.opener).toBeNull();
    expect(link.href).toBe(url);
    expect(link.rel).toBe("noreferrer");
    expect(link.click).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
