import { vi } from "vite-plus/test";

export const FIRST_MOVED_ROW_PRESS_MS = 500;

export function sidebarClock() {
  let now = 0;
  const spy = vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    advance: (ms: number) => void (now += ms),
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}
