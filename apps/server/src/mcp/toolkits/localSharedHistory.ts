import * as Schema from "effect/Schema";

export const LocalSharedHistoryOutcome = Schema.Struct({
  effect: Schema.Literal("unchanged"),
  deletionPath: Schema.String,
  authority: Schema.Literal("signed-in-account"),
});

export const localSharedHistoryOutcome = {
  effect: "unchanged",
  deletionPath: "Settings > Shared context",
  authority: "signed-in-account",
} satisfies typeof LocalSharedHistoryOutcome.Type;
