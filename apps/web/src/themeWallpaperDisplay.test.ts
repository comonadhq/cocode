import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { createThemeWallpaperDisplay } from "./themeWallpaperDisplay";
import type { ThemeWallpaperSource } from "./themeWallpaperStorage";

const PUBLISHED = {
  kind: "published",
  environmentId: EnvironmentId.make("env-published"),
  themeId: "aurora",
  revision: "1-2-3",
} satisfies ThemeWallpaperSource;
const OTHER_ENVIRONMENT = {
  ...PUBLISHED,
  environmentId: EnvironmentId.make("env-other"),
};
const WALLPAPER = new Blob(["wallpaper fixture"], { type: "image/png" });

function enableFakeTimers() {
  vi.useFakeTimers();
  return { [Symbol.dispose]: () => vi.useRealTimers() };
}

describe("theme wallpaper display", () => {
  it("bounds transient retries and recovers the applied image on reconnect", async () => {
    using _timers = enableFakeTimers();
    using createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:wallpaper");
    using revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const read = vi.fn<() => Promise<Blob>>().mockRejectedValue(new Error("Offline"));
    const paint = vi.fn();
    const display = createThemeWallpaperDisplay({ read, paint });
    display.select(PUBLISHED);
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledTimes(5);
    expect(paint).not.toHaveBeenCalled();

    read.mockResolvedValue(WALLPAPER);
    display.recover();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenLastCalledWith(PUBLISHED, expect.any(AbortSignal));
    expect(createUrl).toHaveBeenCalledWith(WALLPAPER);
    expect(paint).toHaveBeenLastCalledWith("blob:wallpaper");
    display.select({ ...PUBLISHED });
    display.recover();
    expect(read).toHaveBeenCalledTimes(6);
    display.dispose();
    expect(paint).toHaveBeenLastCalledWith(null);
    expect(revokeUrl).toHaveBeenCalledWith("blob:wallpaper");
  });

  it("[control:int-wallpaper-current] drops a late response when a same-named theme belongs to another environment", async () => {
    using _timers = enableFakeTimers();
    using createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:wallpaper");
    using _revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const first = Promise.withResolvers<Blob>();
    const next = Promise.withResolvers<Blob>();
    const read = vi
      .fn<(source: ThemeWallpaperSource, signal: AbortSignal) => Promise<Blob>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise);
    const display = createThemeWallpaperDisplay({ read, paint: vi.fn() });
    display.select(PUBLISHED);
    display.select(OTHER_ENVIRONMENT);
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    first.resolve(WALLPAPER);
    await vi.advanceTimersByTimeAsync(0);
    expect(createUrl).not.toHaveBeenCalled();

    next.resolve(WALLPAPER);
    await vi.advanceTimersByTimeAsync(0);
    expect(createUrl).toHaveBeenCalledOnce();
    display.dispose();
  });
});
