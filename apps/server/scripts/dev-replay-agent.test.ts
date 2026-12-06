// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { parseQuestionRound } from "@cocode/shared/questionRound";

import { parseReplayTurns, SCENARIOS } from "./dev-replay-agent.ts";

describe("dev replay agent", () => {
  it("question-round ends turn 1 with a three-question round and turn 2 with none", () => {
    const isAgentMessageChunk = Schema.is(
      Schema.Struct({
        update: Schema.Struct({
          sessionUpdate: Schema.Literal("agent_message_chunk"),
          content: Schema.Struct({ text: Schema.String }),
        }),
      }),
    );
    const turns = SCENARIOS.filter(({ id }) => id === "question-round").flatMap(({ file }) =>
      parseReplayTurns(NodeFS.readFileSync(new URL(file, import.meta.url), "utf8")),
    );
    const rounds = turns.map((turn) =>
      parseQuestionRound(
        turn.frames
          .flatMap(({ frame }) =>
            isAgentMessageChunk(frame.params) ? [frame.params.update.content.text] : [],
          )
          .join(""),
      ),
    );
    expect(rounds).toHaveLength(2);
    const [first, second] = rounds;
    expect(
      first?.questions.map(({ label, recommended, options }) => ({
        label,
        recommended,
        letters: options.map(({ letter }) => letter),
      })),
    ).toEqual([
      { label: "Q1", recommended: "a", letters: ["a", "b"] },
      { label: "Q2", recommended: "a", letters: ["a", "b"] },
      { label: "Q3", recommended: "a", letters: ["a", "b", "c"] },
    ]);
    expect(first?.hasDefaults).toBe(true);
    expect(second).toBeNull();
  });
});
