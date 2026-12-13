import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { PullRequestStackLayerContent } from "./PullRequestStackLayerContent";

it("[control:sync-fix-53984] keeps the first word of a truncated Arabic layer title visible", async () => {
  const title = "إصلاح صفحة تسجيل الدخول في التطبيق بعد التحديث الأخير";
  await using screen = await render(
    <div style={{ width: 200, display: "flex" }}>
      <PullRequestStackLayerContent
        layer={{ number: 2, headBranch: "feature", headSha: "abc123", state: "open", title }}
      />
    </div>,
  );
  const label = screen.getByText(title, { exact: true });
  await expect.element(label).toBeVisible();
  const element = label.element();
  const text = requirePresent(element.firstChild);
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, "إصلاح".length);
  const word = range.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  expect(word.left).toBeGreaterThanOrEqual(box.left - 0.5);
  expect(word.right).toBeLessThanOrEqual(box.right + 0.5);
});
