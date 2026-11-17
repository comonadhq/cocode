import { expect, it } from "vite-plus/test";

import { compactionBlocksSteering, composerRunsDraftLocally } from "./composerDispatch.ts";

it("blocks steering for explicit compaction, and for automatic compaction unless the provider takes steers then", () => {
  const during = (
    text: string | undefined,
    attachments: ReadonlyArray<unknown> = [],
    steersDuringCompaction = true,
  ) =>
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: true,
      steersDuringCompaction,
      run: { userMessageId: "user" },
      messages: [
        ...(text === undefined ? [] : [{ id: "user", text, attachments }]),
        { id: "later", text: "/compact" },
      ],
    });

  for (const text of ["/compact", "  /COMPACT  ", "/compact keep the debugging notes"]) {
    expect(during(text)).toBe(true);
  }
  for (const text of ["Read the code", "/compactify", "please /compact", undefined]) {
    expect(during(text)).toBe(false);
  }
  expect(during("/compact", [{}])).toBe(false);
  expect(during("Read the code", [], false)).toBe(true);

  expect(
    compactionBlocksSteering({
      compactCommandIsActive: true,
      compactionRunning: false,
      steersDuringCompaction: true,
      run: undefined,
      messages: undefined,
    }),
  ).toBe(true);
  expect(
    compactionBlocksSteering({
      compactCommandIsActive: false,
      compactionRunning: false,
      steersDuringCompaction: false,
      run: { userMessageId: "user" },
      messages: [{ id: "user", text: "/compact" }],
    }),
  ).toBe(false);
});
it("recognizes supported local commands while keeping ordinary messages and approval replies on the provider path", () => {
  const capabilities = {
    holdsOnlyText: true,
    sideChat: true,
    usageLimits: true,
    codexFeedback: true,
    freshSession: true,
  };
  for (const text of ["/side Why?", "/usage-limits", "/feedback Slow", "/clear"]) {
    expect(composerRunsDraftLocally({ ...capabilities, text })).toBe(true);
  }
  expect(composerRunsDraftLocally({ ...capabilities, text: "Please fix this" })).toBe(false);
  expect(
    composerRunsDraftLocally({
      ...capabilities,
      text: "/clear",
      holdsOnlyText: false,
    }),
  ).toBe(false);
  expect(
    composerRunsDraftLocally({
      ...capabilities,
      text: "/side Why?",
      sideChat: false,
    }),
  ).toBe(false);
});
