import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect } from "vite-plus/test";
import { shouldTypeToFocusComposer } from "~/components/chat/composerFocusRedirect";

export function expectPreviewPaging(element: HTMLElement | null) {
  const preview = requirePresent(element);
  preview.focus();
  expect(preview).toHaveFocus();
  const redirected: string[] = [];
  for (const { key, shiftKey } of [
    { key: " ", shiftKey: false },
    { key: " ", shiftKey: true },
    { key: "Z", shiftKey: true },
  ]) {
    preview.addEventListener(
      "keydown",
      (event) => {
        if (shouldTypeToFocusComposer(event)) redirected.push(event.key);
      },
      { once: true, capture: true },
    );
    preview.dispatchEvent(
      new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, composed: true }),
    );
  }
  expect(redirected).toEqual(["Z"]);
}
