import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";

import { findUnpinnedUses } from "./action-pins-check.mjs";

const SHA = "d23441a48e516b6c34aea4fa41551a30e30af803";
const PATH = ".github/workflows/x.yml";

it.each([
  ["a tag ref", "      - uses: actions/checkout@v6", "actions/checkout@v6"],
  [
    "a commit without its version comment",
    `        uses: actions/checkout@${SHA}`,
    `actions/checkout@${SHA}`,
  ],
  [
    "a 39-character ref",
    `        uses: actions/checkout@${SHA.slice(1)} # v6`,
    `actions/checkout@${SHA.slice(1)} # v6`,
  ],
  ["a commit with its version comment", `        uses: actions/checkout@${SHA} # v6`, undefined],
  ["a local action", "        uses: ./.github/actions/setup-ci-deps", undefined],
  ["a key that only ends in uses", "  statuses: write", undefined],
])("[control:ci-pins-parser] reads %s", (_case, line, ref) => {
  NodeAssert.deepEqual(
    findUnpinnedUses([{ path: PATH, text: `steps:\n${line}\n` }]),
    ref === undefined ? [] : [{ path: PATH, line: 2, ref }],
  );
});
