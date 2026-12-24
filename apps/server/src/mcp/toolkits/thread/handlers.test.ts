import { expect, it } from "@effect/vitest";
import { MessageId, RunId } from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@cocode/contracts/orchestrationV2";

import { cutQueuedText, normalizeAnswerKeys, queueEntry } from "./handlers.ts";

it("[control:sync-fix-52782] keeps clusters at queue text limits", () => {
  const prefix = "a".repeat(999);
  for (const cluster of ["🇺🇸", "ကါ", "e\u0301", "👩‍💻"]) {
    expect(cutQueuedText(prefix + cluster, 1000)).toEqual({ text: prefix, truncated: true });
  }
  const exact = prefix + "🙂";
  expect(cutQueuedText(exact, 1000)).toEqual({ text: exact, truncated: false });
  expect(cutQueuedText(exact + "!", 1000)).toEqual({ text: exact, truncated: true });
});

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("[control:sync-fix-53671-keys] normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  const unchanged: ReadonlyArray<[Record<string, string>, string[]]> = [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"a\\"b"': "Ambiguous" }, ['a"b', 'a\\"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ];
  for (const [answers, ids] of unchanged) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});
