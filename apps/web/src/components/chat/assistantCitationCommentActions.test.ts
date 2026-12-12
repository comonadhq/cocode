import { expect, it } from "vite-plus/test";
import { citationCommentAction } from "./assistantCitationCommentActions";

it("[control:sync-cite-50206] keeps Save and Send distinct and leaves modified line breaks to the editor", () => {
  const enter = { key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
  expect(citationCommentAction(enter, true)).toBe("save");
  expect(citationCommentAction({ ...enter, ctrlKey: true }, true)).toBe("send");
  expect(citationCommentAction({ ...enter, metaKey: true }, false)).toBe("save");
  expect(citationCommentAction({ ...enter, shiftKey: true }, true)).toBeNull();
  expect(citationCommentAction({ ...enter, altKey: true, metaKey: true }, true)).toBeNull();
});
