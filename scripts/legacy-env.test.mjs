import assert from "node:assert/strict";
import test from "node:test";

import { applyLegacyEnv } from "./legacy-env.mjs";

test("copies T3CODE_* when COCODE_* is unset", () => {
  const env = { T3CODE_CHANNEL: "nightly", COCODE_CHANNEL: "" };
  assert.deepEqual(applyLegacyEnv(env), ["COCODE_CHANNEL"]);
  assert.equal(env.COCODE_CHANNEL, "nightly");
});
