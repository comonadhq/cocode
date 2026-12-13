import { expect, it } from "vite-plus/test";
import { inspectThemeRoleFromUtilitiesAtElement as inspect } from "./themeInspector";
it("[control:sync-fix-52542] inspects the active paint and ignores a ring without a width", () => {
  const button = document.createElement("button");
  button.className = "bg-muted dark:bg-primary/80 light:bg-accent";
  expect(inspect(button)?.role).toBe("accentSurface");
  button.classList.add("dark");
  expect(inspect(button)?.role).toBe("messageAction");
  button.className = "bg-muted data-[state=on]:bg-primary";
  expect(inspect(button)?.role).toBe("muted");
  button.dataset.state = "on";
  expect(inspect(button)?.role).toBe("messageAction");
  button.className = "ring-ring";
  expect(inspect(button)).toBeNull();
  button.classList.add("ring-2");
  expect(inspect(button)?.role).toBe("focus");
});
it("[control:sync-fix-53375] inspects nested and negated switch states and defers conflicting paints", () => {
  const button = document.createElement("button");
  button.className = "dark bg-muted dark:data-checked:not-data-disabled:bg-primary";
  expect(inspect(button)?.role).toBe("muted");
  button.dataset.checked = "";
  expect(inspect(button)?.role).toBe("messageAction");
  button.dataset.disabled = "";
  expect(inspect(button)?.role).toBe("muted");
  button.className = "bg-muted data-checked:bg-primary data-disabled:bg-accent";
  expect(inspect(button)).toBeNull();
});
