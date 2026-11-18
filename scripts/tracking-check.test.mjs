import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";

import { findTrackingViolations } from "./tracking-check.mjs";

const idsIn = (path, text) => findTrackingViolations([{ path, text }]).map(({ id }) => id);

it.each([
  ['import posthog from "posthog-node";', "posthog"],
  ['const key = "phc_XOWci4oZP4VvLiEyrFqkFjP4CZn55mjYYBMR";', "posthog-key"],
  ['const host = "https://ingest.code.comonad.co.uk/batch";', "t3-ingest-host"],
  [
    '"endpoint": "https://cocode-task-cache.pinglabs.workers.dev/projects/cocode"',
    "t3-cloudflare-account",
  ],
  ['tracesUrl: "https://api.axiom.co/v1/traces",', "axiom-host"],
  ['import * as Axiom from "@alchemy.run/axiom";', "axiom-sdk"],
  ["token: ${{ secrets.AXIOM_TOKEN }}", "axiom-credential"],
  ['import { Observe } from "expo-observe";', "expo-observe"],
  ["const secret = env.T3CHAT_LINK_SECRET;", "t3-chat"],
  ["export const CoCodeChatAccounts = Context.Service();", "t3-chat"],
  ['import mixpanel from "mixpanel-browser";', "analytics-sdk"],
  ['    "@vercel/analytics": "1.5.0",', "analytics-sdk"],
  ['const res = await fetch("https://us.i.posthog.com/batch/");', "posthog"],
  ["COCODE_TELEMETRY_ENABLED=false", "telemetry-opt-out"],
  ["VITE_RELAY_OTLP_TRACES_URL: url,", "relay-trace-export"],
  ["yield* AnalyticsService.record(event);", "analytics-symbol"],
  ['record("client.turn.requested", props);', "analytics-event"],
])("flags %s as %s", (line, id) => {
  NodeAssert.deepEqual(idsIn("apps/server/src/x.ts", line), [id]);
});

it("reports the file and line of a T3 tracking reference", () => {
  NodeAssert.deepEqual(
    findTrackingViolations([
      { path: "apps/web/src/a.ts", text: 'const a = 1;\nimport "posthog-js";' },
    ]),
    [{ path: "apps/web/src/a.ts", line: 2, id: "posthog", text: '"posthog-js' }],
  );
});

it.each([
  'dsn: "https://abc@o4512322505080832.ingest.de.sentry.io/4512322508423248",',
  "COCODE_OTLP_TRACES_URL=http://localhost:4318/v1/traces",
  'const channel = process.env.COCODE_TELEMETRY_CHANNEL ?? "stable";',
  "yield* ResourceTelemetry.publish(sample);",
  'const limit = usage.windows["5h"];',
  'for (const query of ["posthog", "cron"]) {',
  'const isLegacyCoCodeChatDark = storedTheme === "cocode-chat-dark";',
  'url: "https://cocode.chat/",',
  '  "@statsig/js-client",',
])("passes non-tracking code: %s", (line) => {
  NodeAssert.deepEqual(idsIn("apps/server/src/x.ts", line), []);
});

it("does not treat arbitrary Cursor patch text as unchanged vendor context", () => {
  NodeAssert.deepEqual(idsIn("apps/server/schema/expo.graphql", "type PostHogEvent"), []);
  NodeAssert.deepEqual(idsIn("pnpm-lock.yaml", "/@distilled.cloud/axiom@1.0.0"), []);
  const vendorContext = 'fetch("https://us.i.posthog.com/batch/")';
  NodeAssert.deepEqual(idsIn("patches/@cursor__sdk@1.2.0.patch", vendorContext), ["posthog"]);
  NodeAssert.deepEqual(idsIn("apps/server/src/x.ts", vendorContext), ["posthog"]);
});

it("checks added or changed tracking in a Cursor SDK hunk", () => {
  const path = "patches/@cursor__sdk@1.3.1.patch";
  const call = 'fetch("https://us.i.posthog.com/batch/")';
  const unchanged = `setup();${call};${"existing;".repeat(8)}`;
  const patch = (before, after) =>
    [
      "diff --git a/dist/index.js b/dist/index.js",
      "--- a/dist/index.js",
      "+++ b/dist/index.js",
      "@@ -1 +1 @@",
      `-${before}`,
      `+${after}`,
    ].join("\n");
  NodeAssert.deepEqual(idsIn(path, patch(unchanged, `${unchanged}resume();`)), []);
  NodeAssert.deepEqual(idsIn(path, patch(unchanged, `${unchanged}${call};`)), ["posthog"]);
  NodeAssert.deepEqual(idsIn(path, patch(unchanged, unchanged.replace("fetch(", "send("))), [
    "posthog",
  ]);
});
