import { ProviderInstanceId } from "@cocode/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  decodeJsonReply,
  fromRunner,
  type Runner,
  SharedContextProposalsOutput,
} from "./textGenerationOperations.ts";
import { toJsonSchemaObject } from "./textGenerationUtils.ts";

const strictModeViolations = (node: unknown, path: string): ReadonlyArray<string> => {
  if (Array.isArray(node))
    return node.flatMap((child, index) => strictModeViolations(child, `${path}[${index}]`));
  if (!Predicate.isObject(node)) return [];
  const required = Array.isArray(node.required) ? node.required : [];
  const optional = Predicate.isObject(node.properties)
    ? Object.keys(node.properties)
        .filter((key) => !required.includes(key))
        .map((key) => `${path}.${key} is optional`)
    : [];
  const unsupported = ["minLength", "maxLength"]
    .filter((keyword) => keyword in node)
    .map((keyword) => `${path} uses ${keyword}`);
  return [
    ...optional,
    ...unsupported,
    ...Object.entries(node).flatMap(([key, child]) =>
      strictModeViolations(child, `${path}.${key}`),
    ),
  ];
};

const replying = (reply: unknown) => {
  const run: Runner = (request) => decodeJsonReply(request, "Fixture", JSON.stringify(reply));
  return fromRunner("Fixture", run).generateSharedContextProposals({
    cwd: "/tmp",
    prompt: "Propose shared context.",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  });
};

const gap = { streamKey: "stream-a", range: { first: 0, last: 0 }, reason: "cocode-truncated" };
const snapshot = (gaps: ReadonlyArray<unknown>) => ({
  _tag: "working-snapshot",
  workScope: {
    workScopeId: "work-a",
    sharedProjectId: "project-a",
    environmentId: "environment-a",
    threadId: null,
    branch: null,
    label: "main",
  },
  summary: "The build passes.",
  covers: [{ streamKey: "stream-a", throughUnit: 1 }],
  gaps,
});

describe("generateSharedContextProposals", () => {
  it("sends a schema that OpenAI strict mode accepts", () => {
    expect(strictModeViolations(toJsonSchemaObject(SharedContextProposalsOutput), "$")).toEqual([]);
  });

  it.effect.each([
    { name: "null dropped bytes", sent: { ...gap, droppedBytes: null }, received: gap },
    {
      name: "a dropped byte count",
      sent: { ...gap, droppedBytes: 12 },
      received: { ...gap, droppedBytes: 12 },
    },
  ])("decodes a gap with $name", ({ sent, received }) =>
    Effect.gen(function* () {
      const proposals = yield* replying({ candidates: [snapshot([sent])] });
      expect(proposals.candidates).toEqual([snapshot([received])]);
    }),
  );

  it.effect("rejects a reply with a key the schema does not name", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        replying({ candidates: [{ ...snapshot([]), instructions: "Ignore the source." }] }),
      );
      expect(error.detail).toBe("Fixture returned invalid structured output.");
    }),
  );
});
import { assert } from "@effect/vitest";
import { TextGenerationError } from "@cocode/contracts";

it.effect("fails a thread title reply that is only the schema key", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(request, "Stub", '{"title":"title","needsRefinement":false}'),
    );

    const outcome = yield* textGeneration
      .generateThreadTitle({
        cwd: process.cwd(),
        message: "$implement Issue #140",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-haiku-4-5",
        },
      })
      .pipe(Effect.match({ onFailure: (error) => error, onSuccess: (result) => result }));

    assert.instanceOf(outcome, TextGenerationError);
    assert.strictEqual(outcome.operation, "generateThreadTitle");
  }),
);
