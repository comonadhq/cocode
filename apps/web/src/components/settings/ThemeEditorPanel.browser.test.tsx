import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, render } from "../../../test/render";
import {
  applyThemePalette,
  createVividThemeColors,
  CUSTOM_THEMES_STORAGE_KEY,
  getCustomThemes,
  getDefaultThemeColors,
  installCustomTheme,
  invalidateCustomThemes,
  removeCustomTheme,
  themeIdFromName,
} from "../../themePalette";
import {
  forgetWallpaperRemoval,
  readWallpaperRemovals,
  type UploadedThemeWallpaper,
} from "../../themeWallpaperStorage";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ThemeEditorPanel } from "./ThemeEditorPanel";

// The editor floats beside the Settings dialog, whose Esc handler sits on the document.
async function renderBesideSettings() {
  const onSettingsOpenChange = vi.fn();
  const onEditorOpenChange = vi.fn();
  await using stack = new AsyncDisposableStack();
  stack.use(
    await render(
      <>
        <Dialog onOpenChange={onSettingsOpenChange} open>
          <DialogPopup>
            <DialogTitle>Settings</DialogTitle>
          </DialogPopup>
        </Dialog>
        <ThemeEditorPanel
          open
          onOpenChange={onEditorOpenChange}
          onSaved={() => true}
          editingTheme={null}
          initialAppearance="light"
          restoreTheme={() => {}}
        />
      </>,
    ),
  );
  // Settings moves focus in on a later frame; landing after the test focuses the editor, it steals it.
  await expect.element(page.getByRole("button", { name: "Close" })).toHaveFocus();
  const screen = stack.move();
  return {
    onSettingsOpenChange,
    onEditorOpenChange,
    [Symbol.asyncDispose]: () => screen.disposeAsync(),
  };
}

const IME_ESCAPE_229 = { key: "Escape", keyCode: 229, bubbles: true, cancelable: true };

// The modal Settings dialog marks the editor inert, hiding it from role queries and pointer input.
async function editorElement(selector: string) {
  const query = () => document.querySelector<HTMLElement>(`[data-theme-editor-panel] ${selector}`);
  await expect.poll(query).toBeTruthy();
  return requirePresent(query());
}

describe("ThemeEditorPanel", () => {
  it("[control:sync-fix-52320] finds an advanced color through accents in the query", async () => {
    await using screen = await render(
      <ThemeEditorPanel
        open
        onOpenChange={() => {}}
        onSaved={() => true}
        editingTheme={null}
        initialAppearance="light"
        restoreTheme={() => applyThemePalette("light")}
      />,
    );
    const advanced = await editorElement('[role="switch"][aria-label="Use advanced theme colors"]');
    await act(() => advanced.click());
    const query = screen.getByRole("textbox", { name: "Filter colors" });
    const background = screen.getByRole("textbox", { name: "Background hex value" });
    await expect.element(background).toBeVisible();
    await userEvent.fill(query, "báckground");
    expect(background.query()).not.toBeNull();
    expect(screen.getByRole("textbox", { name: "Border hex value" }).query()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.element(query).toHaveValue("");
  });

  it("previews supported CSS and clears the preview when closed", async () => {
    const restoreTheme = () => applyThemePalette("light");
    function Fixture() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <div data-theme-css-fixture>Style preview</div>
          <ThemeEditorPanel
            open={open}
            onOpenChange={setOpen}
            onSaved={() => true}
            editingTheme={null}
            initialAppearance="light"
            restoreTheme={restoreTheme}
          />
        </>
      );
    }
    await using screen = await render(<Fixture />);
    await screen.getByText("Custom CSS", { exact: true }).click();
    const editor = screen.getByRole("textbox", { name: "Shared CSS" });
    const probe = screen.getByText("Style preview").element();
    const readStyle = () => getComputedStyle(probe).getPropertyValue("--preview-changed").trim();
    const css = "[data-theme-css-fixture] { --preview-changed: active; }";
    await editor.fill(css);
    await expect.poll(readStyle).toBe("active");

    await editor.fill(css + '\n@import "fixture.css";');
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect.poll(readStyle).toBe("");

    await editor.fill(css);
    await expect.poll(readStyle).toBe("active");
    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(readStyle).toBe("");
  });

  it("clears the saved wallpaper and records its environment for removal while offline", async () => {
    const wallpaper: UploadedThemeWallpaper = {
      kind: "uploaded",
      environmentId: EnvironmentId.make("wallpaper-env"),
      id: "3d20ff99-cdc9-4d0a-8612-79c990ad42fd",
    };
    const previous = window.localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    using _storage = {
      [Symbol.dispose]() {
        if (previous === null) window.localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        else window.localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
        invalidateCustomThemes();
        forgetWallpaperRemoval(wallpaper);
      },
    };
    const theme = installCustomTheme({
      id: "wallpaper-fixture",
      label: "Wallpaper fixture",
      appearance: "dark",
      colors: getDefaultThemeColors("dark"),
      wallpaper,
      managed: true,
    });
    await using screen = await render(
      <ThemeEditorPanel
        open
        onOpenChange={() => {}}
        onSaved={() => true}
        editingTheme={theme}
        initialAppearance="dark"
        restoreTheme={() => {}}
      />,
    );

    await screen.getByRole("button", { name: "Remove wallpaper" }).click();
    expect(getCustomThemes().find(({ id }) => id === theme.id)?.wallpaper).toEqual(wallpaper);
    await screen.getByRole("button", { name: "Save changes" }).click();
    expect(getCustomThemes().find(({ id }) => id === theme.id)).toEqual({
      id: theme.id,
      appearance: theme.appearance,
      label: theme.label,
      colors: theme.colors,
      managed: true,
    });
    expect(readWallpaperRemovals()).toContainEqual({
      asset: { environmentId: wallpaper.environmentId, id: wallpaper.id },
      after: 0,
    });
  });

  it("closes on Escape from the Custom CSS editor without closing Settings", async () => {
    await using view = await renderBesideSettings();
    const cssSummary = await editorElement("summary");
    expect(cssSummary.textContent).toContain("Custom CSS");
    cssSummary.click();

    const editor = await editorElement("details textarea");
    editor.focus();
    const imeEscape = new KeyboardEvent("keydown", IME_ESCAPE_229);
    await act(() => editor.dispatchEvent(imeEscape));
    expect(imeEscape.defaultPrevented).toBe(false);
    await act(() =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
          repeat: true,
        }),
      ),
    );

    expect(view.onEditorOpenChange).not.toHaveBeenCalled();
    expect(view.onSettingsOpenChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");

    expect(view.onEditorOpenChange).toHaveBeenCalledWith(false);
    expect(view.onSettingsOpenChange).not.toHaveBeenCalled();
  });

  it("rejects invalid simple colors on submit and preserves them while editing the sibling color", async () => {
    const themeName = "Invalid simple color test";
    using _cleanup = {
      [Symbol.dispose]() {
        removeCustomTheme(themeIdFromName(themeName));
        applyThemePalette("light");
      },
    };
    const onOpenChange = vi.fn();
    const onSaved = vi.fn(() => true);
    await using screen = await render(
      <ThemeEditorPanel
        open
        onOpenChange={onOpenChange}
        onSaved={onSaved}
        editingTheme={null}
        initialAppearance="dark"
        restoreTheme={() => {}}
      />,
    );

    const background = screen.getByRole("textbox", { name: "Background hex value" });
    const accent = screen.getByRole("textbox", { name: "Accent hex value" });
    await userEvent.fill(screen.getByRole("textbox", { name: "Theme name" }), themeName);
    await userEvent.fill(background, "#112233");
    await userEvent.keyboard("{Backspace}");
    await expect.element(background).toHaveValue("#11223");

    await userEvent.click(screen.getByRole("button", { name: "Create theme", exact: true }));
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(getCustomThemes().find((theme) => theme.label === themeName)).toBeUndefined();
    await expect
      .element(screen.getByText(/The color for "canvas" must be a literal CSS color/))
      .toBeVisible();

    await userEvent.fill(accent, "#3366cc");
    await expect.element(background).toHaveValue("#11223");
    await expect.element(accent).toHaveValue("#3366cc");

    await userEvent.fill(background, "#112233");
    await userEvent.click(screen.getByRole("button", { name: "Create theme", exact: true }));
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const saved = getCustomThemes().find((theme) => theme.label === themeName);
    expect(saved?.managed).toBe(true);
    expect(saved?.colors).toEqual(createVividThemeColors("dark", "#112233", "#3366cc"));
  });
});
