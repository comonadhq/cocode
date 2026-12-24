import { CommandId, ThreadId } from "@cocode/contracts/baseSchemas";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { COCODE_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./cocode.ts";
import { callMcpTool } from "./mcp.ts";

test("MCP reads a delegated thread copied with raw colons", WEB, async ({ cocode, app }) => {
  const project = await cocode.project("delegated-read");
  const raw = "thread:delegated-task:command:mcp:scenario:delegate-task:1";
  const encoded = ThreadId.make(
    `thread:delegated-task:${encodeURIComponent("command:mcp:scenario:delegate-task:1")}`,
  );
  await runPromise(
    Effect.flatMap(rpcClient(COCODE_HOME, app.baseUrl ?? ""), (client) =>
      Effect.gen(function* () {
        const { projects } = yield* client["orchestration.getArchivedShellSnapshot"]({});
        const projectId = projects.find((entry) => entry.workspaceRoot === project)?.id;
        if (!projectId) throw new Error("The scenario project was not found.");
        yield* client["orchestration.dispatchCommand"]({
          type: "thread.create",
          commandId: CommandId.make("scenario:delegated-read"),
          threadId: encoded,
          projectId,
          title: "Delegated read target",
          createdBy: "user",
          creationSource: "web",
          modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
      }),
    ).pipe(Effect.scoped),
  );
  const result = await runPromise(
    callMcpTool(app.baseUrl ?? "", "read-only", {
      name: "cocode_thread_read",
      arguments: { threadId: raw },
    }),
  );
  expect(result).toContain("Delegated read target");
});
