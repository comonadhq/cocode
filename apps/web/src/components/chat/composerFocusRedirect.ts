import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { eventDocument, isElementOfAnyWindow } from "~/lib/ownerWindow";

export const TYPE_TO_FOCUS_EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");
export const SPACE_ACTIVATED_SELECTOR = [
  "button",
  "summary",
  "audio[controls]",
  "video[controls]",
  '[role="application"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");
const TYPE_TO_FOCUS_INTERACTIVE_SELECTOR = `a[href],${SPACE_ACTIVATED_SELECTOR}`;
// Closed popups can stay mounted; match only open or closing layers.
export const TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  '[data-slot="alert-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="command-dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="dialog-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="sheet-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="sidebar"][data-mobile="true"]:is([data-open],[data-ending-style])',
  '[data-slot="menu-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="select-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="popover-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="combobox-popup"]:is([data-open],[data-ending-style])',
  '[data-slot="autocomplete-popup"]:is([data-open],[data-ending-style])',
].join(",");

export function eventPathContainsSelector(event: Event, selector: string): boolean {
  const path = event.composedPath();
  if (path.length === 0) {
    return isElementOfAnyWindow(event.target) && event.target.closest(selector) !== null;
  }
  let last: Element | null = null;
  for (const target of path) {
    if (!isElementOfAnyWindow(target)) continue;
    if (target.matches(selector)) return true;
    last = target;
  }
  return last !== null && last.parentElement !== null && last.closest(selector) !== null;
}

const SECRET_REQUEST_SELECTOR = '[data-v2-item-type="secret_request"]';
const SURFACE_LAUNCHER_KEYS_ATTRIBUTE = "data-surface-launcher-keys";
const PENDING_USER_INPUT_OPTIONS_ATTRIBUTE = "data-pending-user-input-options";

// The right-panel launcher registers its own window capture listener when it
// mounts. When the panel opens after page load that listener runs after ours,
// so we must leave its letters alone or the composer takes them first.
function isSurfaceLauncherKey(event: KeyboardEvent): boolean {
  const launcherKeys = eventDocument(event)
    .querySelector(`[${SURFACE_LAUNCHER_KEYS_ATTRIBUTE}]`)
    ?.getAttribute(SURFACE_LAUNCHER_KEYS_ATTRIBUTE)
    ?.toLowerCase();
  const key = surfaceShortcutKey(event);
  return key !== null && (launcherKeys?.includes(key) ?? false);
}

function isPendingUserInputOptionKey(event: KeyboardEvent): boolean {
  if (!/^[1-9]$/.test(event.key)) return false;
  const count = eventDocument(event)
    .querySelector(`[${PENDING_USER_INPUT_OPTIONS_ATTRIBUTE}]`)
    ?.getAttribute(PENDING_USER_INPUT_OPTIONS_ATTRIBUTE);
  return Number(event.key) <= Number(count);
}

function isKeyClaimedInPath(event: KeyboardEvent): boolean {
  const base = event.key === " " ? "Space" : event.key.toUpperCase();
  const key = event.shiftKey ? `Shift+${base}` : base;
  return event
    .composedPath()
    .some(
      (target) =>
        isElementOfAnyWindow(target) &&
        (target.getAttribute("aria-keyshortcuts")?.split(/\s+/).includes(key) ?? false),
    );
}

export function shouldRedirectInputToComposer(event: KeyboardEvent | ClipboardEvent): boolean {
  if (event.defaultPrevented) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR)) return false;
  // Never persist or send secret-request typing through the composer.
  if (eventPathContainsSelector(event, SECRET_REQUEST_SELECTOR)) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_INTERACTIVE_SELECTOR)) return false;
  const doc = eventDocument(event);
  if (doc.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return false;
  if (doc.querySelector('[data-chat-column-maximized-away="true"]')) return false;
  return true;
}

export function shouldTypeToFocusComposer(event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key.length !== 1) return false;
  if (!shouldRedirectInputToComposer(event)) return false;
  if (isSurfaceLauncherKey(event)) return false;
  if (isPendingUserInputOptionKey(event)) return false;
  if (isKeyClaimedInPath(event)) return false;

  return true;
}

export function pasteTextToFocusComposer(event: ClipboardEvent): string | null {
  if (!event.clipboardData || event.clipboardData.files.length > 0) return null;
  if (!shouldRedirectInputToComposer(event)) return null;
  const text = event.clipboardData.getData("text/plain");
  return text.length > 0 ? text : null;
}
