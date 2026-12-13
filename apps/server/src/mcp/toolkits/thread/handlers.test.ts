import { expect, it } from "@effect/vitest";
import { cutQueuedText } from "./handlers.ts";

it("[control:sync-fix-52782] keeps clusters at queue text limits", () => {
  const prefix = "a".repeat(999);
  for (const cluster of ["🇺🇸", "ကါ", "e\u0301", "👩‍💻"]) {
    expect(cutQueuedText(prefix + cluster, 1000)).toEqual({ text: prefix, truncated: true });
  }
  const exact = prefix + "🙂";
  expect(cutQueuedText(exact, 1000)).toEqual({ text: exact, truncated: false });
  expect(cutQueuedText(exact + "!", 1000)).toEqual({ text: exact, truncated: true });
});
