import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { COCODE_HOME } from "../e2e.config.ts";
import { ScenarioError } from "./shell.ts";
import { runPromise, test, WEB } from "./cocode.ts";
import { callMcpTool } from "./mcp.ts";

const SettingsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeSettings = Schema.decodeEffect(SettingsJson);
const encodeSettings = Schema.encodeEffect(SettingsJson);

// A token from `auth session issue` acts at most in approval-required mode, so the thread must too.
const approvalRequiredThreads = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settingsPath = (yield* Path.Path).join(COCODE_HOME, "userdata/settings.json");
  const original = yield* fs.readFileString(settingsPath);
  const settings = yield* decodeSettings(original);
  return {
    apply: fs.writeFileString(
      settingsPath,
      yield* encodeSettings({
        ...settings,
        defaultRuntimeMode: "approval-required",
      }),
    ),
    restore: fs.writeFileString(settingsPath, original),
  };
});

const archiveOverMcp = Effect.fn("scenario.archiveOverMcp")(function* (
  baseUrl: string,
  threadId: string,
) {
  const result = yield* callMcpTool(baseUrl, "approval-required", {
    name: "cocode_thread_organize",
    arguments: { threadId, action: "archive" },
  });
  if (result.includes('"isError":true')) {
    return yield* new ScenarioError({ message: `Archive failed: ${result}` });
  }
});

test(
  "Settings Archived lists a thread archived elsewhere while it is open",
  WEB,
  async ({ cocode, app, screen }) => {
    const settings = await runPromise(approvalRequiredThreads);
    try {
      await runPromise(settings.apply);
      const project = await cocode.project("demo");
      const thread = await cocode.thread({
        project,
        title: "Archived elsewhere",
        messages: ["first"],
      });
      await cocode.open("/settings/archived");
      await expect(screen.getByText("No archived threads")).toBeVisible();

      await runPromise(archiveOverMcp(app.baseUrl ?? "", thread.threadId));

      await expect(screen.getByRole("button", "Unarchive Archived elsewhere")).toBeVisible();
      await app.screenshot("archived-list");
    } finally {
      await runPromise(settings.restore);
    }
  },
);
