# 0031. Dual-stroke inset focus halo for themed web and desktop controls

Date: 2026-12-01
Status: Accepted

## Context

In the web and desktop UI (which share the `apps/web` bundle), `Button`, `Switch`, and `Badge` previously painted keyboard focus with `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background`. In Tailwind v4, `ring-offset-*` draws an outset shadow while `ring-inset` draws an inset ring directly over the element fill, so `--ring` touched `--primary` (`--app-theme-message-action`) with no separating canvas stroke.

Across all five built-in palettes in light and dark modes, raw `--ring` against `--primary` measured between `1.00:1` and `1.72:1` (issue `#61`), and editing `--ring` alone cannot simultaneously clear `3:1` against both `--primary` and `--background` in Grove, Ocean, Ember, and Iris dark modes. Additionally, `forced-colors: active` strips `box-shadow` (making ring-only focus indicators disappear), `Button` primary/destructive bevel shadows (`inset-shadow-*`) compete with an inset separator, overlay buttons sit on arbitrary light or dark images, and controls flush with `overflow-hidden` or `ScrollArea` edges clip outset rings.

## Decisions

### D1. Shared dual-stroke inset focus halo without palette edits

`apps/web/src/components/ui/focusHalo.ts` exports `focusHaloClassName` (and `overlayFocusHaloClassName`) as a zero-import leaf module consumed by `buttonVariants` (`apps/web/src/components/ui/button.tsx`), `Switch` (`apps/web/src/components/ui/switch.tsx`), and `badgeVariants` (`apps/web/src/components/ui/badge.tsx`) without altering any built-in palette tokens or introducing module-init cycles across `~/lib/utils`:

- Outer 2px inset stroke: `focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring`.
- Inner contrasting canvas separator: `focus-visible:inset-shadow-[0_0_0_3px_var(--background)]`.
- Forced-colors fallback: `forced-colors:focus-visible:outline-[Highlight]`.

`Button` `default` and `destructive` variants scope their bevel `inset-shadow` utilities to `not-focus-visible:` so keyboard focus (including while pressed) never loses the `--background` separator. `Button` transitions `scale`, `Switch` transitions `background-color` only (not `outline-color` or `box-shadow`), and `Badge` omits `transition-shadow` so outer outline and inner separator appear and clear together.

Across all ten built-in palette and mode combinations, the outer `--ring` stroke contrasts between `3.71:1` and `8.57:1` against its adjacent `--background` separator (and `>= 3.58:1` on standard light/dark), while the inner `--background` separator contrasts `>= 4.36:1` against `--primary` in nine of ten built-in combinations. CoCode Chat dark retains its ratified tokens with a `2.16:1` canvas-to-fill edge while its `--ring` against `--background` stroke supplies `3.71:1` `[criterion:S4-FOCUS-4]`.

### D2. High-contrast overlay halo, Switch and polymorphic Badge coverage, forced colors, and unclipped scroll edges

- Overlay button variants (`media-close`, `media-navigation`, `overlay`) override the themed halo with `focus-visible:outline-white focus-visible:inset-shadow-[0_0_0_3px_black]` while keeping `forced-colors:focus-visible:outline-[Highlight]`, delivering a `21:1` internal stroke contrast over both white and black image regions without touching `media-close`'s unfocused `ring-1 ring-white/20` affordance `[criterion:S4-FOCUS-1]`.
- `Switch` renders the halo on `SwitchPrimitive.Root` across `checked`, `unchecked`, and `mixed` states in both `default` and `sm` sizes; its `2px` padding keeps `SwitchPrimitive.Thumb` inside the `2px` outline band, and pointer clicks do not activate `:focus-visible` `[criterion:S4-FOCUS-2]`.
- `badgeVariants` attaches `focusHaloClassName` directly rather than scoping it to `[button&,a&]:`, so polymorphic button, anchor, and focusable tooltip-trigger `Badge` elements all paint the halo on keyboard focus while plain static `Badge` spans remain out of the tab order `[criterion:S4-FOCUS-3]`.
- Under `forced-colors: active`, Chromium strips `box-shadow` to `none`, and `forced-colors:focus-visible:outline-[Highlight]` still paints a distinct `2px` `-2px`-inset `Highlight` outline on `Button`, overlay `Button`, `Switch`, and interactive `Badge` `[criterion:S4-FOCUS-5]`.
- Because both the `-outline-offset-2` outline and `inset-shadow` draw strictly within the element border box, controls flush against `overflow-hidden` and `ScrollArea` edges clip zero edges while keyboard tabbing scrolls targets into view `[criterion:S4-FOCUS-6]`.

## Consequences

- `Button`, `Switch`, and interactive `Badge` match the existing inset dual-stroke pattern established by `Checkbox` and `Radio` while preserving every ratified built-in theme color.
- Browser verification in `apps/web/src/components/ui/focusHalo.browser.test.tsx` drives real Chromium computed styles, `forced-colors: active` emulation, and framebuffer pixel checks alongside `apps/web/src/themePalette.test.ts`.

## Proof contract

- `focusHaloClassName`, `Button`, `Switch`, and `Badge` are the concrete boundaries modeled by `.astack/models/WebFocusHalo.tla` and mapped in `.astack/s4-focus-controls.json`.
- `apps/web/src/themePalette.test.ts` checks `[control:s4-focus-palette-contrast]`, and `apps/web/src/components/ui/focusHalo.browser.test.tsx` checks `[control:s4-focus-computed-palettes]`, `[control:s4-focus-overlay-variants]`, `[control:s4-focus-switch]`, `[control:s4-focus-badge]`, `[control:s4-focus-forced-colors]`, and `[control:s4-focus-overflow-scroll]`.
