import { BUILT_IN_THEMES } from "@cocode/shared/themePalettes";
import { converter } from "culori/fn";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { applyThemePalette, getThemeModes } from "../../themePalette";
import { Badge } from "./badge";
import { Button } from "./button";
import { ScrollArea } from "./scroll-area";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./shared-tooltip";
import { Switch } from "./switch";

const toRgb = converter("rgb");

type Rgb = readonly [number, number, number];

type Rgba = readonly [number, number, number, number];

function parseRgba(color: string): Rgba {
  const parsed = toRgb(color);
  if (!parsed) throw new Error(`Could not parse color: ${color}`);
  return [
    Math.round(Math.min(1, Math.max(0, parsed.r)) * 255),
    Math.round(Math.min(1, Math.max(0, parsed.g)) * 255),
    Math.round(Math.min(1, Math.max(0, parsed.b)) * 255),
    parsed.alpha ?? 1,
  ];
}

function parseRgb(color: string): Rgb {
  const [r, g, b] = parseRgba(color);
  return [r, g, b];
}

function compositeOver(foreground: Rgba, background: Rgb): Rgb {
  const alpha = foreground[3];
  return [
    Math.round(foreground[0] * alpha + background[0] * (1 - alpha)),
    Math.round(foreground[1] * alpha + background[1] * (1 - alpha)),
    Math.round(foreground[2] * alpha + background[2] * (1 - alpha)),
  ];
}

function rgbDistance(first: Rgb, second: Rgb): number {
  return Math.max(
    Math.abs(first[0] - second[0]),
    Math.abs(first[1] - second[1]),
    Math.abs(first[2] - second[2]),
  );
}

function contrastRatio(first: Rgb, second: Rgb): number {
  const luminance = (rgb: Rgb) =>
    rgb
      .map((channel) => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      })
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function resolveCssRgba(cssExpression: string, context: HTMLElement = document.body): Rgba {
  const probe = document.createElement("div");
  probe.style.color = cssExpression;
  context.append(probe);
  try {
    return parseRgba(getComputedStyle(probe).color);
  } finally {
    probe.remove();
  }
}

function resolveCssColor(cssExpression: string, context: HTMLElement = document.body): Rgb {
  const [r, g, b] = resolveCssRgba(cssExpression, context);
  return [r, g, b];
}

function extractShadowColor(
  boxShadow: string,
  expectedSpreadPx: number,
  inset: boolean,
): { readonly rgb: Rgb; readonly alpha: number } | null {
  if (!boxShadow || boxShadow === "none") return null;
  const suffix = inset ? "\\s+inset" : "(?!\\s+inset)";
  const pattern = new RegExp(
    `(rgba?\\([^)]+\\)|oklch\\([^)]+\\)|oklab\\([^)]+\\)|color\\([^)]+\\))\\s+0px\\s+0px\\s+0px\\s+${expectedSpreadPx}px${suffix}`,
  );
  const match = boxShadow.match(pattern);
  if (!match?.[1]) return null;
  const parsed = toRgb(match[1]);
  if (!parsed) return null;
  return { rgb: parseRgb(match[1]), alpha: parsed.alpha ?? 1 };
}

function extractInsetShadowColor(boxShadow: string, expectedSpreadPx: number): Rgb | null {
  return extractShadowColor(boxShadow, expectedSpreadPx, true)?.rgb ?? null;
}

function expectDualStrokeComputed(
  element: HTMLElement,
  expectedOutline: Rgb,
  expectedSeparator: Rgb,
  label: string,
) {
  const style = getComputedStyle(element);
  expect(style.outlineStyle, `${label} outlineStyle`).toBe("solid");
  expect(style.outlineWidth, `${label} outlineWidth`).toBe("2px");
  expect(style.outlineOffset, `${label} outlineOffset`).toBe("-2px");
  expect(
    rgbDistance(parseRgb(style.outlineColor), expectedOutline),
    `${label} outlineColor`,
  ).toBeLessThanOrEqual(2);
  const separator = extractInsetShadowColor(style.boxShadow, 3);
  expect(separator, `${label} inset separator in boxShadow (${style.boxShadow})`).not.toBeNull();
  expect(
    rgbDistance(separator!, expectedSeparator),
    `${label} separator color`,
  ).toBeLessThanOrEqual(2);
}

function expectNoFocusOutline(element: HTMLElement, label: string) {
  const style = getComputedStyle(element);
  expect(style.outlineStyle, `${label} outlineStyle`).toBe("none");
  expect(extractInsetShadowColor(style.boxShadow, 3), `${label} inset separator`).toBeNull();
}

async function capturePixels(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  const clip = {
    x: Math.max(0, Math.floor(rect.left)),
    y: Math.max(0, Math.floor(rect.top)),
    width: Math.max(1, Math.ceil(rect.width)),
    height: Math.max(1, Math.ceil(rect.height)),
  };
  const base64 = await commands.screenshotRect(clip);
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const dpr = canvas.width / clip.width;
  const originX = rect.left - clip.x;
  const originY = rect.top - clip.y;
  return {
    width: rect.width,
    height: rect.height,
    pixel(cssX: number, cssY: number): Rgb {
      const px = Math.min(canvas.width - 1, Math.max(0, Math.round((originX + cssX) * dpr)));
      const py = Math.min(canvas.height - 1, Math.max(0, Math.round((originY + cssY) * dpr)));
      const offset = (py * canvas.width + px) * 4;
      return [image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!];
    },
  };
}

function useThemeReset(): Disposable {
  const root = document.documentElement;
  const priorClass = root.className;
  const priorStyle = root.getAttribute("style");
  const priorThemeId = root.dataset.themeId;
  return {
    [Symbol.dispose]() {
      root.className = priorClass;
      if (priorStyle === null) root.removeAttribute("style");
      else root.setAttribute("style", priorStyle);
      if (priorThemeId === undefined) delete root.dataset.themeId;
      else root.dataset.themeId = priorThemeId;
    },
  };
}

describe("dual-stroke focus halo", () => {
  it("[control:s4-focus-computed-palettes] renders a contrasting dual-stroke halo across all 10 built-in palette/mode combinations on Button, Switch, and interactive Badge", async () => {
    using _theme = useThemeReset();
    await using screen = await render(
      <div className="flex items-center gap-4 bg-background p-6">
        <button type="button">Palette focus start</button>
        <Button variant="default">Save changes</Button>
        <Button variant="destructive">Delete item</Button>
        <Switch aria-label="Enable sync" defaultChecked />
        <Badge render={<button type="button" />} variant="default">
          Active tag
        </Badge>
      </div>,
    );

    const sentinel = screen
      .getByRole("button", { name: "Palette focus start" })
      .element() as HTMLElement;
    const primaryButton = screen
      .getByRole("button", { name: "Save changes" })
      .element() as HTMLElement;
    const destructiveButton = screen
      .getByRole("button", { name: "Delete item" })
      .element() as HTMLElement;
    const switchControl = screen
      .getByRole("switch", { name: "Enable sync" })
      .element() as HTMLElement;
    const badgeButton = screen.getByRole("button", { name: "Active tag" }).element() as HTMLElement;

    let combinations = 0;
    for (const theme of BUILT_IN_THEMES) {
      for (const mode of getThemeModes(theme)) {
        combinations += 1;
        document.documentElement.classList.toggle("dark", mode === "dark");
        applyThemePalette(theme.id, mode);

        const ringRgb = resolveCssColor("var(--ring)");
        const backgroundRgb = resolveCssColor("var(--background)");
        const primaryRgb = resolveCssColor("var(--primary)");
        const label = `${theme.id}/${mode}`;

        expect(
          contrastRatio(ringRgb, backgroundRgb),
          `${label} ring vs separator`,
        ).toBeGreaterThanOrEqual(3.2);
        if (theme.id === "cocode-chat" && mode === "dark") {
          expect(
            contrastRatio(backgroundRgb, primaryRgb),
            `${label} separator vs fill`,
          ).toBeGreaterThanOrEqual(2.1);
        } else {
          expect(
            contrastRatio(backgroundRgb, primaryRgb),
            `${label} separator vs fill`,
          ).toBeGreaterThanOrEqual(3.0);
        }

        // Start keyboard focus cleanly at the first control.
        sentinel.focus();
        await userEvent.tab();
        expect(document.activeElement).toBe(primaryButton);
        expectDualStrokeComputed(primaryButton, ringRgb, backgroundRgb, `${label} primary Button`);

        // Verify actual painted outer --ring stroke (y=1) vs inner --background separator (y=3).
        const primaryShot = await capturePixels(primaryButton);
        const primaryMidX = Math.floor(primaryShot.width / 2);
        const paintedRing = primaryShot.pixel(primaryMidX, 1);
        const paintedSeparator = primaryShot.pixel(primaryMidX, 3);
        expect(
          contrastRatio(paintedRing, paintedSeparator),
          `${label} painted primary Button outer-vs-separator contrast`,
        ).toBeGreaterThanOrEqual(3.2);

        // Holding active press while keyboard-focused must keep the focus separator intact.
        primaryButton.setAttribute("data-pressed", "");
        expectDualStrokeComputed(
          primaryButton,
          ringRgb,
          backgroundRgb,
          `${label} pressed primary Button`,
        );
        primaryButton.removeAttribute("data-pressed");

        await userEvent.tab();
        expect(document.activeElement).toBe(destructiveButton);
        expectDualStrokeComputed(
          destructiveButton,
          ringRgb,
          backgroundRgb,
          `${label} destructive Button`,
        );

        await userEvent.tab();
        expect(document.activeElement).toBe(switchControl);
        expectDualStrokeComputed(switchControl, ringRgb, backgroundRgb, `${label} Switch`);

        await userEvent.tab();
        expect(document.activeElement).toBe(badgeButton);
        expectDualStrokeComputed(badgeButton, ringRgb, backgroundRgb, `${label} Badge`);
      }
    }

    expect(combinations).toBe(10);
  });

  it("[control:s4-focus-overlay-variants] preserves a high-contrast dual-stroke indicator on overlay variants over light and dark regions while keeping unfocused media-close affordance", async () => {
    const white: Rgb = [255, 255, 255];
    const black: Rgb = [0, 0, 0];

    await using screen = await render(
      <div className="flex flex-col gap-4 p-4">
        {(["light", "dark"] as const).map((backdrop) => (
          <div
            key={backdrop}
            className={
              backdrop === "light"
                ? "relative flex h-24 w-80 items-center justify-around bg-white p-4"
                : "relative flex h-24 w-80 items-center justify-around bg-black p-4"
            }
          >
            <Button size="icon" variant="media-close" aria-label={`Close ${backdrop}`}>
              X
            </Button>
            <Button
              size="icon"
              variant="media-navigation"
              className="static translate-y-0"
              aria-label={`Next ${backdrop}`}
            >
              &gt;
            </Button>
            <Button size="sm" variant="overlay" aria-label={`Overlay ${backdrop}`}>
              Inspect
            </Button>
          </div>
        ))}
      </div>,
    );

    const lightClose = screen.getByRole("button", { name: "Close light" }).element() as HTMLElement;
    const darkClose = screen.getByRole("button", { name: "Close dark" }).element() as HTMLElement;

    // Unfocused media-close keeps its subtle white ring-1 affordance and no focus outline.
    expectNoFocusOutline(lightClose, "unfocused media-close");
    const unfocusedRing = extractShadowColor(getComputedStyle(lightClose).boxShadow, 1, false);
    expect(unfocusedRing, "unfocused media-close ring-1").not.toBeNull();
    expect(rgbDistance(unfocusedRing!.rgb, white)).toBeLessThanOrEqual(2);
    expect(unfocusedRing!.alpha).toBeCloseTo(0.2, 2);
    expectNoFocusOutline(darkClose, "unfocused dark media-close");

    for (const label of [
      "Close light",
      "Next light",
      "Overlay light",
      "Close dark",
      "Next dark",
      "Overlay dark",
    ]) {
      await userEvent.tab();
      const button = screen.getByRole("button", { name: label }).element() as HTMLElement;
      expect(document.activeElement).toBe(button);
      expectDualStrokeComputed(button, white, black, `${label} focused`);

      // Pressed state keeps the white-over-black dual-stroke halo.
      button.setAttribute("data-pressed", "");
      expectDualStrokeComputed(button, white, black, `${label} pressed`);
      button.removeAttribute("data-pressed");

      // Painted pixels show the white outer stroke (y=1) and dark inner separator (y=2.5) at top center.
      const shot = await capturePixels(button);
      const midX = Math.floor(shot.width / 2);
      const outerStroke = shot.pixel(midX, 1);
      const innerSeparator = shot.pixel(midX, 3);
      expect(
        contrastRatio(outerStroke, innerSeparator),
        `${label} painted stroke contrast`,
      ).toBeGreaterThanOrEqual(10);
    }
  });

  it("[control:s4-focus-switch] keeps the halo visible across checked, unchecked, mixed, and both sizes without triggering on mouse click", async () => {
    using _theme = useThemeReset();
    document.documentElement.classList.remove("dark");
    applyThemePalette("grove", "light");

    await using screen = await render(
      <div className="flex items-center gap-6 bg-background p-6">
        <button type="button">Start sentinel</button>
        <Switch aria-label="Default switch" defaultChecked size="default" />
        <Switch aria-label="Small switch" defaultChecked={false} size="sm" />
        <Switch aria-label="Mixed switch" mixed size="default" />
      </div>,
    );

    const ringRgb = resolveCssColor("var(--ring)");
    const backgroundRgb = resolveCssColor("var(--background)");
    const sentinel = screen
      .getByRole("button", { name: "Start sentinel" })
      .element() as HTMLElement;
    const defaultSwitch = screen
      .getByRole("switch", { name: "Default switch" })
      .element() as HTMLElement;
    const smallSwitch = screen
      .getByRole("switch", { name: "Small switch" })
      .element() as HTMLElement;
    const mixedSwitch = screen
      .getByRole("switch", { name: "Mixed switch" })
      .element() as HTMLElement;

    // Pointer click toggles state without painting a keyboard focus-visible halo.
    await userEvent.click(defaultSwitch);
    expect(defaultSwitch.getAttribute("aria-checked")).toBe("false");
    expectNoFocusOutline(defaultSwitch, "pointer-clicked Switch");
    await userEvent.click(defaultSwitch);
    expect(defaultSwitch.getAttribute("aria-checked")).toBe("true");
    expectNoFocusOutline(defaultSwitch, "pointer-rechecked Switch");
    sentinel.focus();

    // Keyboard Tab + Space across both sizes and checked/unchecked/mixed states.
    for (const [el, label, expectToggle] of [
      [defaultSwitch, "default Switch", true],
      [smallSwitch, "sm Switch", true],
      [mixedSwitch, "mixed Switch", false],
    ] as const) {
      await userEvent.tab();
      expect(document.activeElement).toBe(el);
      expectDualStrokeComputed(el, ringRgb, backgroundRgb, `${label} initial`);

      // Thumb sits inside the 2px outline band so it never covers the outer stroke.
      const rootRect = el.getBoundingClientRect();
      const thumb = el.querySelector("[data-slot='switch-thumb']") as HTMLElement;
      const thumbRect = thumb.getBoundingClientRect();
      expect(thumbRect.top - rootRect.top, `${label} thumb top clearance`).toBeGreaterThanOrEqual(
        1.5,
      );
      expect(
        rootRect.bottom - thumbRect.bottom,
        `${label} thumb bottom clearance`,
      ).toBeGreaterThanOrEqual(1.5);

      // Verify painted pixels along top center show the ring stroke.
      const shot = await capturePixels(el);
      const topCenter = shot.pixel(Math.floor(shot.width / 2), 1);
      expect(rgbDistance(topCenter, ringRgb), `${label} painted top outline`).toBeLessThan(40);

      if (expectToggle) {
        const before = el.getAttribute("aria-checked");
        await userEvent.keyboard(" ");
        expect(el.getAttribute("aria-checked")).not.toBe(before);
        expectDualStrokeComputed(el, ringRgb, backgroundRgb, `${label} after Space toggle`);
      } else {
        expect(el.getAttribute("aria-checked")).toBe("mixed");
      }
    }
  });

  it("[control:s4-focus-badge] applies the halo to polymorphic button, anchor, and focusable tooltip Badges while keeping static Badges out of tab order", async () => {
    using _theme = useThemeReset();
    document.documentElement.classList.remove("dark");
    applyThemePalette("ocean", "light");
    const onBadgeClick = vi.fn();

    await using screen = await render(
      <SharedTooltipProvider>
        <div className="flex items-center gap-4 bg-background p-6">
          <Badge variant="default">Static badge</Badge>
          <Badge render={<button type="button" onClick={onBadgeClick} />} variant="default">
            Action badge
          </Badge>
          <Badge
            render={
              <a
                href="#badge-link"
                onClick={(event) => {
                  event.preventDefault();
                }}
              />
            }
            variant="default"
          >
            Link badge
          </Badge>
          <SharedTooltipTrigger
            render={<Badge tabIndex={0} variant="default" />}
            label="Tooltip details"
          >
            Info badge
          </SharedTooltipTrigger>
        </div>
      </SharedTooltipProvider>,
    );

    const ringRgb = resolveCssColor("var(--ring)");
    const backgroundRgb = resolveCssColor("var(--background)");
    const staticBadge = screen.getByText("Static badge").element() as HTMLElement;
    const actionBadge = screen
      .getByRole("button", { name: "Action badge" })
      .element() as HTMLElement;
    const linkBadge = screen.getByRole("link", { name: "Link badge" }).element() as HTMLElement;
    const infoBadge = screen.getByText("Info badge").element() as HTMLElement;

    expect(staticBadge.tabIndex).toBe(-1);

    // Tab 1 skips Static badge and lands on Action badge.
    await userEvent.tab();
    expect(document.activeElement).toBe(actionBadge);
    expectDualStrokeComputed(actionBadge, ringRgb, backgroundRgb, "button Badge");
    await userEvent.keyboard("{Enter}");
    expect(onBadgeClick).toHaveBeenCalledOnce();

    // Tab 2 lands on anchor Badge.
    await userEvent.tab();
    expect(document.activeElement).toBe(linkBadge);
    expectDualStrokeComputed(linkBadge, ringRgb, backgroundRgb, "anchor Badge");

    // Tab 3 lands on focusable tooltip-trigger Badge (rendered as a span, not button/a).
    await userEvent.tab();
    expect(document.activeElement).toBe(infoBadge);
    expect(infoBadge.tagName).toBe("SPAN");
    expectDualStrokeComputed(infoBadge, ringRgb, backgroundRgb, "tooltip Badge");
    await expect.element(page.getByText("Tooltip details")).toBeVisible();
  });

  it("[control:s4-focus-forced-colors] paints a distinct forced-colors keyboard focus outline on Button, overlay Button, Switch, and interactive Badge when box-shadow is stripped", async () => {
    await commands.emulateForcedColors("active");
    expect(window.matchMedia("(forced-colors: active)").matches).toBe(true);

    await using screen = await render(
      <div className="flex flex-wrap items-center gap-4 bg-background p-6">
        <Button variant="default">Idle button</Button>
        <Button variant="default">Forced primary</Button>
        <Button size="icon" variant="media-close" aria-label="Forced close">
          X
        </Button>
        <Switch aria-label="Forced switch" defaultChecked />
        <Badge render={<button type="button" />} variant="default">
          Forced badge
        </Badge>
      </div>,
    );

    const highlightRgba = resolveCssRgba("Highlight");
    const highlightRgb: Rgb = [highlightRgba[0], highlightRgba[1], highlightRgba[2]];
    const idleButton = screen.getByRole("button", { name: "Idle button" }).element() as HTMLElement;
    const primaryButton = screen
      .getByRole("button", { name: "Forced primary" })
      .element() as HTMLElement;
    const closeButton = screen
      .getByRole("button", { name: "Forced close" })
      .element() as HTMLElement;
    const switchControl = screen
      .getByRole("switch", { name: "Forced switch" })
      .element() as HTMLElement;
    const badgeButton = screen
      .getByRole("button", { name: "Forced badge" })
      .element() as HTMLElement;

    expect(getComputedStyle(idleButton).outlineStyle).toBe("none");
    const idlePixels = await capturePixels(idleButton);
    const idleTopEdge = idlePixels.pixel(Math.floor(idlePixels.width / 2), 1);

    // Tab past Idle button onto each control and verify forced-colors outline + painted edge diff.
    await userEvent.tab();
    expect(document.activeElement).toBe(idleButton);

    for (const [el, label] of [
      [primaryButton, "forced primary Button"],
      [closeButton, "forced media-close Button"],
      [switchControl, "forced Switch"],
      [badgeButton, "forced Badge"],
    ] as const) {
      const unfocusedShot = await capturePixels(el);
      await userEvent.tab();
      expect(document.activeElement).toBe(el);

      const style = getComputedStyle(el);
      // Chromium strips box-shadow under forced-colors: active.
      expect(style.boxShadow, `${label} stripped boxShadow`).toBe("none");
      expect(style.outlineStyle, `${label} outlineStyle`).toBe("solid");
      expect(style.outlineWidth, `${label} outlineWidth`).toBe("2px");
      expect(style.outlineOffset, `${label} outlineOffset`).toBe("-2px");
      expect(
        rgbDistance(parseRgb(style.outlineColor), highlightRgb),
        `${label} Highlight outlineColor`,
      ).toBeLessThanOrEqual(2);

      const focusedShot = await capturePixels(el);
      const sampleY = Math.floor(focusedShot.height / 2);
      const beforeEdge = unfocusedShot.pixel(1, sampleY);
      const afterEdge = focusedShot.pixel(1, sampleY);
      const expectedPainted = compositeOver(highlightRgba, beforeEdge);
      expect(
        contrastRatio(beforeEdge, afterEdge),
        `${label} painted outline contrast against unfocused edge`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        rgbDistance(afterEdge, expectedPainted),
        `${label} painted outline matches composited Highlight`,
      ).toBeLessThanOrEqual(4);
    }

    // Idle button stays unfocused after tabbing away.
    expect(getComputedStyle(idleButton).outlineStyle).toBe("none");
    const idleAfterPixels = await capturePixels(idleButton);
    expect(
      rgbDistance(idleTopEdge, idleAfterPixels.pixel(Math.floor(idleAfterPixels.width / 2), 1)),
    ).toBeLessThanOrEqual(2);
  });

  it("[control:s4-focus-overflow-scroll] keeps all 4 edges unclipped when first and last controls sit flush against overflow-hidden and ScrollArea edges", async () => {
    using _theme = useThemeReset();
    document.documentElement.classList.remove("dark");
    applyThemePalette("ember", "light");

    await using screen = await render(
      <div className="flex flex-col gap-4 bg-background p-6">
        <div className="w-56 overflow-hidden">
          <Button className="w-full" variant="default">
            Overflow-hidden action
          </Button>
        </div>
        <ScrollArea className="h-32 w-56 overflow-hidden border border-border" hideScrollbars>
          <div className="flex flex-col gap-3">
            <Button className="w-full" variant="default">
              First edge action
            </Button>
            <div className="h-28 shrink-0" />
            <Button className="w-full" variant="default">
              Last edge action
            </Button>
          </div>
        </ScrollArea>
      </div>,
    );

    const ringRgb = resolveCssColor("var(--ring)");
    const backgroundRgb = resolveCssColor("var(--background)");
    const clippedButton = screen
      .getByRole("button", { name: "Overflow-hidden action" })
      .element() as HTMLElement;
    const viewport = screen.container.querySelector(
      "[data-slot='scroll-area-viewport']",
    ) as HTMLElement;
    const first = screen
      .getByRole("button", { name: "First edge action" })
      .element() as HTMLElement;
    const last = screen.getByRole("button", { name: "Last edge action" }).element() as HTMLElement;

    const assertAllEdgesPainted = async (el: HTMLElement, label: string) => {
      expectDualStrokeComputed(el, ringRgb, backgroundRgb, label);
      const shot = await capturePixels(el);
      const midX = Math.floor(shot.width / 2);
      const midY = Math.floor(shot.height / 2);
      for (const [edge, px, py] of [
        ["top", midX, 1],
        ["bottom", midX, shot.height - 2],
        ["left", 1, midY],
        ["right", shot.width - 2, midY],
      ] as const) {
        expect(
          rgbDistance(shot.pixel(px, py), ringRgb),
          `${label} ${edge} edge painted`,
        ).toBeLessThan(40);
      }
    };

    const assertVisibleUnclipped = async (el: HTMLElement, label: string) => {
      const vpRect = viewport.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      expect(elRect.top, `${label} top inside viewport`).toBeGreaterThanOrEqual(vpRect.top - 0.5);
      expect(elRect.bottom, `${label} bottom inside viewport`).toBeLessThanOrEqual(
        vpRect.bottom + 0.5,
      );
      expect(elRect.left, `${label} left inside viewport`).toBeGreaterThanOrEqual(
        vpRect.left - 0.5,
      );
      expect(elRect.right, `${label} right inside viewport`).toBeLessThanOrEqual(
        vpRect.right + 0.5,
      );
      await assertAllEdgesPainted(el, label);
    };

    // Tab 1: control sitting flush inside an overflow-hidden wrapper clips 0 of 4 edges.
    await userEvent.tab();
    expect(document.activeElement).toBe(clippedButton);
    await assertAllEdgesPainted(clippedButton, "overflow-hidden flush control");

    // Tab past the scrollable ScrollArea viewport onto the first flush control.
    await userEvent.tab();
    if (document.activeElement === viewport) {
      await userEvent.tab();
    }
    expect(document.activeElement).toBe(first);
    await assertVisibleUnclipped(first, "first flush control");

    // Tab forward to offscreen last control -> scrolls into view flush at bottom edge.
    await userEvent.tab();
    expect(document.activeElement).toBe(last);
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
    });
    await assertVisibleUnclipped(last, "last flush control");

    // Shift+Tab back to first control -> scrolls back to top with 0 clipped edges.
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(first);
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBe(0);
    });
    await assertVisibleUnclipped(first, "first control after Shift+Tab");
  });
});
