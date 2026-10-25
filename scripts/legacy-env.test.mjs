import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";

import { applyLegacyEnv } from "./legacy-env.mjs";

it("copies T3CODE_* when COCODE_* is unset", () => {
  const env = { T3CODE_CHANNEL: "nightly", COCODE_CHANNEL: "" };
  NodeAssert.deepEqual(applyLegacyEnv(env), ["COCODE_CHANNEL"]);
  NodeAssert.equal(env.COCODE_CHANNEL, "nightly");
});
