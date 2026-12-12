import { createContext, use } from "react";

// React draws pop-outs from the main renderer, so globals still point at the main window.
export const OwnerWindowContext = createContext<Window | null>(null);

export const useOwnerWindow = (): Window => use(OwnerWindowContext) ?? window;

export function eventDocument(event: KeyboardEvent | ClipboardEvent): Document {
  if (isElementOfAnyWindow(event.target)) return event.target.ownerDocument;
  if ("view" in event && event.view) return event.view.document;
  return document;
}

// Parsed markup uses the child window's Element constructor.
export function isElementOfAnyWindow(target: EventTarget | null): target is Element {
  return target !== null && "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;
}
