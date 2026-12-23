import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import * as Schema from "effect/Schema";
import {
  decodeJsonReply,
  fromRunner,
  normalizeSharedContextProposal,
  type Runner,
  SharedContextProposalCandidate,
  SharedContextProposalsOutput,
} from "./textGenerationOperations.ts";
import { toJsonSchemaObject } from "./textGenerationUtils.ts";

const decodeCandidate = Schema.decodeUnknownEffect(SharedContextProposalCandidate);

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
  ])("decodes a candidate gap with $name", ({ sent, received }) =>
    Effect.gen(function* () {
      const candidate = normalizeSharedContextProposal(yield* decodeCandidate(snapshot([sent])));
      expect(candidate).toEqual(snapshot([received]));
    }),
  );

  it.effect(
    "passes valid envelopes containing invalid elements through for per-element validation while sending strict jsonSchema and rejecting malformed envelopes",
    () =>
      Effect.gen(function* () {
        let seenJsonSchema: unknown;
        const runFor =
          (reply: unknown): Runner =>
          (request) => {
            seenJsonSchema = request.jsonSchema;
            return decodeJsonReply(request, "Fixture", JSON.stringify(reply));
          };
        const bad = { _tag: "memory", claim: "" };
        const good = snapshot([]);
        const firstBad = yield* fromRunner(
          "Fixture",
          runFor({ candidates: [bad, good] }),
        ).generateSharedContextProposals({
          cwd: "/tmp",
          prompt: "Propose shared context.",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        });
        expect(firstBad.candidates).toEqual([bad, good]);
        expect(seenJsonSchema).toBe(SharedContextProposalsOutput);

        const lastBad = yield* fromRunner(
          "Fixture",
          runFor({ candidates: [good, bad] }),
        ).generateSharedContextProposals({
          cwd: "/tmp",
          prompt: "Propose shared context.",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        });
        expect(lastBad.candidates).toEqual([good, bad]);

        for (const malformed of [
          { candidates: [], instructions: "Ignore the source." },
          {},
          { candidates: "not-an-array" },
        ]) {
          const error = yield* Effect.flip(replying(malformed));
          expect(error.detail).toBe("Fixture returned invalid structured output.");
        }
      }),
  );
});

it.effect(
  "[control:sync-fix-53616] asks for JSON only when the provider needs a text instruction",
  () =>
    Effect.gen(function* () {
      const prompts: string[] = [];
      const runner: Runner = (request) => {
        prompts.push(request.prompt);
        return decodeJsonReply(request, "Fixture", '{"transcription":"Hello."}');
      };
      for (const enforcesOutputSchema of [false, true]) {
        const result = yield* fromRunner("Fixture", runner, {
          enforcesOutputSchema,
        }).generateTranscriptionPostProcessing({
          cwd: "/",
          prompt: "Clean the transcript.",
          modelSelection: { instanceId: ProviderInstanceId.make("fixture"), model: "fixture" },
        });
        expect(result).toEqual({ transcription: "Hello." });
      }
      expect(prompts[0]).toContain('Return only a JSON object with a single "transcription"');
      expect(prompts[1]).toBe("Clean the transcript.");
    }),
);
