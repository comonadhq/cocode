// oxlint-disable effecttsgo/node-builtin-import -- a plain Node server streams the fake OpenCode SSE feed.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";
import * as Exit from "effect/Exit";
import { expect } from "e2e";

import { COCODE_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./cocode.ts";

const ROOT = "ses_scenario_root";
const CHILD = "ses_scenario_child";
const MODEL = { providerID: "openai", modelID: "gpt-5.4-mini" };
const WAKE_TEXT = "The background task returned CHILD_OK.";

const decodeThreadId = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);
const decodeThreadSummary = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ thread: Schema.Struct({ runCount: Schema.Number, status: Schema.String }) }),
  ),
);

const decodeJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeProviderInstances = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
);
const decodePrompt = Schema.decodeUnknownExit(
  Schema.fromJsonString(Schema.Struct({ messageID: Schema.String })),
);

function fakeOpenCode() {
  const providerProbed = Promise.withResolvers<void>();
  const streams = new Set<NodeHttp.ServerResponse>();
  let sequence = 0;
  const emit = (type: string, properties: unknown) => {
    const frame = `data: ${JSON.stringify({ id: `evt_${++sequence}`, type, properties })}\n\n`;
    for (const stream of streams) stream.write(frame);
  };
  const session = (id: string) => ({
    id,
    slug: id,
    version: "1.19.5",
    projectID: "global",
    directory: "/tmp",
    title: id,
    time: { created: 1, updated: 1 },
    ...(id === CHILD ? { parentID: ROOT } : {}),
  });
  const user = (sessionID: string, id: string) =>
    emit("message.updated", {
      sessionID,
      info: { id, sessionID, role: "user", time: { created: 1 }, agent: "build", model: MODEL },
    });
  const answer = (sessionID: string, id: string, parentID: string, text: string) => {
    const info = {
      id,
      parentID,
      sessionID,
      role: "assistant",
      mode: "build",
      agent: "build",
      path: { cwd: "/tmp", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      ...MODEL,
    };
    emit("message.updated", { sessionID, info: { ...info, time: { created: 2 } } });
    emit("message.part.updated", {
      sessionID,
      part: { id: `prt_${id}`, messageID: id, sessionID, type: "text", text },
      time: 2,
    });
    emit("message.updated", {
      sessionID,
      info: { ...info, time: { created: 2, completed: 3 }, finish: "stop" },
    });
  };
  const status = (sessionID: string, type: "busy" | "idle") => {
    emit("session.status", { sessionID, status: { type } });
    if (type === "idle") emit("session.idle", { sessionID });
  };
  const task = (state: "running" | "completed") =>
    emit("message.part.updated", {
      sessionID: ROOT,
      part: {
        id: "prt_task",
        messageID: "msg_tool_step",
        sessionID: ROOT,
        type: "tool",
        tool: "task",
        callID: "call_task",
        state: {
          status: state,
          title: "Return CHILD_OK",
          input: {
            description: "Return CHILD_OK",
            prompt: "Respond exactly CHILD_OK.",
            subagent_type: "general",
            background: true,
          },
          metadata: { sessionId: CHILD, background: true, jobId: CHILD },
          time: { start: 1, ...(state === "completed" ? { end: 2 } : {}) },
          ...(state === "completed" ? { output: "Background task started" } : {}),
        },
      },
      time: 1,
    });

  const runPrompt = (messageID: string) => {
    user(ROOT, messageID);
    status(ROOT, "busy");
    emit("session.created", { sessionID: CHILD, info: session(CHILD) });
    task("running");
    user(CHILD, "msg_child_prompt");
    task("completed");
    emit("session.status", { sessionID: CHILD, status: { type: "busy" } });
    answer(ROOT, "msg_root_answer", messageID, "PARENT_OK");
    status(ROOT, "idle");
  };
  const finishBackgroundTask = () => {
    answer(CHILD, "msg_child_answer", "msg_child_prompt", "CHILD_OK");
    status(CHILD, "idle");
    user(ROOT, "msg_background_result");
    emit("message.part.updated", {
      sessionID: ROOT,
      part: {
        id: "prt_background_result",
        messageID: "msg_background_result",
        sessionID: ROOT,
        type: "text",
        synthetic: true,
        text: `<task id="${CHILD}" state="completed">\n<summary>Background task completed: Return CHILD_OK</summary>\n<task_result>\nCHILD_OK\n</task_result>\n</task>`,
      },
      time: 3,
    });
    status(ROOT, "busy");
    answer(ROOT, "msg_wake_answer", "msg_background_result", WAKE_TEXT);
    status(ROOT, "idle");
  };

  const server = NodeHttp.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://opencode").pathname;
    let body = "";
    for await (const chunk of request) body += chunk;
    const json = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (path === "/event") {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`);
      streams.add(response);
      request.on("close", () => streams.delete(response));
      return;
    }
    if (path === "/api/info") {
      response.writeHead(200, { "content-type": "text/html" });
      return response.end("<!doctype html>");
    }
    if (path === "/global/health") return json({ healthy: true, version: "1.19.5" });
    if (path === "/provider") {
      const model = { id: MODEL.modelID, name: "GPT-5.4 mini", release_date: "2026-01-01" };
      json({
        all: [{ id: MODEL.providerID, name: "OpenAI", models: { [model.id]: model } }],
        default: { [MODEL.providerID]: model.id },
        connected: [MODEL.providerID],
      });
      providerProbed.resolve();
      return;
    }
    if (path === "/agent") return json([{ name: "build", mode: "primary" }]);
    if (path === "/command" || path === "/skill") return json([]);
    if (path === "/session/status") return json({});
    if (path === "/session" && request.method === "POST") return json(session(ROOT));
    const match = /^\/session\/([^/]+)(?:\/([a-z_]+))?$/.exec(path);
    if (match !== null) {
      const [, id = ROOT, action] = match;
      if (action === undefined) return json(session(id));
      if (action === "children") return json([]);
      if (action === "abort") return json(true);
      if (action === "prompt_async") {
        const prompt = decodePrompt(body);
        if (Exit.isFailure(prompt)) {
          response.writeHead(400).end();
          return;
        }
        response.writeHead(204).end();
        return runPrompt(prompt.value.messageID);
      }
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end("{}");
  });
  return { server, finishBackgroundTask, providerProbed: providerProbed.promise };
}

test(
  "An OpenCode 1.x background task's result wakes its settled thread",
  WEB,
  async ({ cocode, app, screen }) => {
    const opencode = fakeOpenCode();
    await new Promise<void>((resolve) => opencode.server.listen(0, "127.0.0.1", resolve));
    try {
      const address = opencode.server.address();
      if (address === null || typeof address === "string") throw new Error("Expected TCP listener");
      const { port } = address;
      const settingsPath = NodePath.join(COCODE_HOME, "userdata/settings.json");
      const settings = decodeJsonObject(await NodeFSP.readFile(settingsPath, "utf8"));
      const instances = decodeProviderInstances(settings.providerInstances ?? {});
      await NodeFSP.writeFile(
        settingsPath,
        JSON.stringify({
          ...settings,
          providerInstances: {
            ...instances,
            opencode: {
              driver: "opencode",
              enabled: true,
              config: { serverUrl: `http://127.0.0.1:${port}` },
            },
          },
        }),
      );
      await opencode.providerProbed;

      const project = await cocode.project("demo");
      const { cli } = makeState(COCODE_HOME);
      const start = [
        "thread",
        "start",
        project,
        "Delegate a background task, then reply PARENT_OK.",
        "--title",
        "Background wake",
        "--provider",
        "opencode",
        "--model",
        `${MODEL.providerID}/${MODEL.modelID}`,
        "--json",
      ];
      const started = await runPromise(cli(start));
      const { threadId } = decodeThreadId(started.stdout);
      await cocode.open({ threadId });

      await expect(screen.getByText("PARENT_OK")).toBeVisible({ timeout: 60_000 });
      opencode.finishBackgroundTask();
      await expect(screen.getByText(WAKE_TEXT)).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          async () => {
            const shown = await runPromise(cli(["thread", "show", threadId, "--json"]));
            const { thread } = decodeThreadSummary(shown.stdout);
            return `${thread.runCount} runs, ${thread.status}`;
          },
          { timeout: 30_000 },
        )
        .toBe("2 runs, completed");
      await app.screenshot("background-result");
    } finally {
      opencode.server.closeAllConnections();
      opencode.server.close();
    }
  },
);
