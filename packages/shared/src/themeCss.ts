import { ThemeCssFields } from "@cocode/contracts";
import { find, ident, parse } from "css-tree";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SaxesParser } from "saxes";

import { THEME_COLOR_ROLES } from "./themePalettes.ts";
import { inspectThemeWallpaper } from "./themeWallpaperImage.ts";

const decodeThemeCss = Schema.decodeUnknownOption(ThemeCssFields);
const svgNamespace = "http://www.w3.org/2000/svg";
const svgElements = new Set([
  "svg",
  "g",
  "defs",
  "rect",
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "linearGradient",
  "radialGradient",
  "stop",
]);
const svgAttributes = new Set([
  "id",
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "d",
  "points",
  "transform",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "fill-rule",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "offset",
  "stop-opacity",
]);
const localFragment = /^#[a-z0-9_-]+$/i;
const svgColor = /^(?!.*url\()[#a-z0-9 .,%()-]+$/i;
const svgFragmentPaint = /^url\(#[a-z0-9_-]+\)$/i;

function isInertSvg(source: string): boolean {
  const parser = new SaxesParser({ xmlns: true });
  let valid = true;
  let root = false;
  parser.on("doctype", () => {
    valid = false;
  });
  parser.on("processinginstruction", () => {
    valid = false;
  });
  parser.on("error", () => {
    valid = false;
  });
  parser.on("opentag", (tag) => {
    if (tag.uri !== svgNamespace || !svgElements.has(tag.local) || (!root && tag.local !== "svg")) {
      valid = false;
    }
    root = true;
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.name === "xmlns" && attribute.value === svgNamespace) continue;
      if (attribute.uri === "" && svgAttributes.has(attribute.local)) continue;
      if (
        attribute.uri === "" &&
        (attribute.local === "fill" ||
          attribute.local === "stroke" ||
          attribute.local === "stop-color") &&
        (svgColor.test(attribute.value) || svgFragmentPaint.test(attribute.value))
      ) {
        continue;
      }
      valid = false;
    }
  });
  parser.write(source).close();
  return valid && root;
}

function isLocalCssUrl(value: string): boolean {
  if (localFragment.test(value)) return true;
  const [mime, encoding] =
    /^data:(image\/(?:jpeg|png|svg\+xml|webp))(;base64)?,/i.exec(value)?.slice(1) ?? [];
  if (mime === undefined) return false;

  const encoded = value.slice(value.indexOf(",") + 1);
  try {
    if (encoding === undefined) {
      return mime.toLowerCase() === "image/svg+xml" && isInertSvg(decodeURIComponent(encoded));
    }
    const body = atob(encoded);
    const bytes = Uint8Array.from(body, (byte) => byte.charCodeAt(0));
    return mime.toLowerCase() === "image/svg+xml"
      ? isInertSvg(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
      : inspectThemeWallpaper(bytes)?.mimeType === mime.toLowerCase();
  } catch {
    return false;
  }
}

const safeAtRules = new Set([
  "container",
  "keyframes",
  "layer",
  "media",
  "starting-style",
  "supports",
]);
const safeFunctions = new Set([
  "abs",
  "acos",
  "asin",
  "atan",
  "atan2",
  "calc",
  "clamp",
  "cos",
  "exp",
  "hypot",
  "log",
  "max",
  "min",
  "mod",
  "pow",
  "rem",
  "round",
  "sign",
  "sin",
  "sqrt",
  "tan",
  "color",
  "color-mix",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "light-dark",
  "oklab",
  "oklch",
  "rgb",
  "rgba",
  "conic-gradient",
  "linear-gradient",
  "radial-gradient",
  "repeating-conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "opacity",
  "saturate",
  "sepia",
  "circle",
  "ellipse",
  "inset",
  "path",
  "polygon",
  "xywh",
  "matrix",
  "matrix3d",
  "perspective",
  "rotate",
  "rotate3d",
  "rotatex",
  "rotatey",
  "rotatez",
  "scale",
  "scale3d",
  "scalex",
  "scaley",
  "scalez",
  "skew",
  "skewx",
  "skewy",
  "translate",
  "translate3d",
  "translatex",
  "translatey",
  "translatez",
  "counter",
  "counters",
  "cubic-bezier",
  "env",
  "fit-content",
  "linear",
  "minmax",
  "repeat",
  "steps",
  "var",
]);

function isThemeCssSafe(css: string): boolean {
  if (css.trim() === "") return true;
  try {
    const tree = parse(css, {
      parseCustomProperty: true,
      onParseError: (error) => {
        throw error;
      },
    });
    const unsafe = find(tree, (node) => {
      if (node.type === "Raw") return true;
      if (node.type === "Atrule") return !safeAtRules.has(ident.decode(node.name).toLowerCase());
      if (node.type === "Function")
        return !safeFunctions.has(ident.decode(node.name).toLowerCase());
      return node.type === "Url" && !isLocalCssUrl(node.value);
    });
    return unsafe === null;
  } catch {
    return false;
  }
}

export function parseThemeCss(value: unknown): ThemeCssFields | null {
  const decoded = decodeThemeCss(value);
  if (Option.isNone(decoded)) return null;
  const { css, cssVariants } = decoded.value;
  return [css, cssVariants?.light, cssVariants?.dark].every(
    (sheet) => sheet === undefined || isThemeCssSafe(sheet),
  )
    ? decoded.value
    : null;
}

const THEME_CSS_HOOKS = [
  { selector: '[data-slot="sidebar"]', styles: "app sidebar" },
  { selector: '[data-slot="sidebar-inner"]', styles: "sidebar surface" },
  { selector: "[data-thread-item]", styles: "sidebar thread row" },
  {
    selector: '[data-slot="project-monogram"]',
    styles: "project icon with letters; its svg holds the tile",
  },
  { selector: "[data-chat-header]", styles: "chat header" },
  { selector: '[data-workspace-area="conversation"]', styles: "chat area, behind the messages" },
  { selector: ".messages-timeline-scroll", styles: "chat scroller" },
  { selector: "[data-timeline-row-kind]", styles: 'chat row, such as ="message" or ="work"' },
  { selector: '[data-message-role="user"]', styles: "user message row" },
  { selector: "[data-user-message-bubble]", styles: "user message bubble" },
  { selector: '[data-message-role="assistant"]', styles: "assistant message row" },
  { selector: ".chat-markdown", styles: "assistant text" },
  { selector: ".chat-markdown-codeblock", styles: "code block" },
  { selector: "[data-chat-composer-form]", styles: "composer" },
  { selector: '[data-slot="composer-host"]', styles: "composer card" },
  { selector: ".composer-tiptap", styles: "composer text" },
  { selector: "[data-thread-details-card]", styles: "thread details card" },
  { selector: "[data-thread-terminal-drawer]", styles: "terminal drawer" },
  { selector: "[data-settings-page-scroll]", styles: "settings page" },
  { selector: '[data-slot="button"]', styles: "button" },
  { selector: '[data-slot="input"]', styles: "text input" },
  { selector: '[data-slot="switch"]', styles: "switch" },
  { selector: '[data-slot="select-trigger"]', styles: "select" },
  { selector: '[data-slot="dialog-popup"]', styles: "dialog" },
  { selector: '[data-slot="popover-popup"]', styles: "popover" },
  { selector: '[data-slot="menu-popup"]', styles: "menu" },
  { selector: '[data-slot="tooltip-popup"]', styles: "tooltip" },
  { selector: '[data-slot="scroll-area-scrollbar"]', styles: "overlay scrollbar" },
  { selector: '[data-slot="scroll-area-thumb"]', styles: "overlay scrollbar thumb" },
] as const;

/** What an agent needs to restyle the app. `cocode_theme_read` returns it. */
export const THEME_GUIDE = [
  "Themes restyle CoCode on web and desktop. Mobile does not use them.",
  "",
  "Colors: `canvas` and `accent` (hex) derive a full palette. `colors` overrides single roles, and `variants.light` or `variants.dark` does that for the other appearance. Prefer colors over CSS.",
  `Roles: ${THEME_COLOR_ROLES.join(", ")}.`,
  "",
  "CSS: `css` applies after the app's styles. Use `cssVariants.light` or `cssVariants.dark` (or `.dark` / `:root:not(.dark)`) for one appearance.",
  "It cannot load files: no @import, no image-set(), and url() only with safe data: images or #id.",
  "For a wallpaper image, copy a JPEG, PNG, or WebP file to `<themesDir>/<themeId>.jpg` (or .png, .webp), beside the theme file. CoCode displays it behind the chat area and exposes it as `var(--theme-wallpaper-image)`. Delete the file to remove it. Do not embed large images in `css`: it holds 100,000 bytes.",
  "The app's own rules can be more specific. If a rule has no effect, add !important.",
  "It cannot reach the terminal text, the file tree, or diff internals. Use color roles for those.",
  "Native scrollbars take `::-webkit-scrollbar` and `::-webkit-scrollbar-thumb`.",
  "Icons are `svg.lucide`. stroke-width, stroke-linecap, and stroke-linejoin restyle them.",
  "",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "You cannot see the result. Make small changes, then ask the user how it looks.",
  "To undo, set `cocode`, the stock CoCode theme, or another built-in theme. An empty `current` means the stock theme or no environment theme.",
].join("\n");
