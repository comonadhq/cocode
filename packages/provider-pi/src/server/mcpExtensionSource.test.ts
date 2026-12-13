// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { assert, describe, it } from "@effect/vitest";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@cocode/provider-core/server/runtimeInstructions";

import {
  PI_COCODE_MCP_EXTENSION_SOURCE,
  PI_COCODE_SERVICE_TIER_COMMAND,
  PI_COCODE_COMPACTION_POINT_COMMAND,
  PI_COCODE_COMPACTION_POINT_STATUS,
  PI_COCODE_PREPARED_COMPACTION_COMMAND,
  PI_MCP_HIDDEN_PREFIX,
  PI_MCP_PUBLIC_PREFIX,
} from "./mcpExtensionSource.ts";
import { loadMcpBridge } from "./mcpBridge.testkit.ts";

type RequestHook = (
  event: { payload: unknown },
  ctx: {
    model: {
      provider: string;
      id?: string;
      api?: string;
      serviceTiers?: ReadonlyArray<{ id: string }>;
    };
  },
) => Record<string, unknown> | undefined;

type CommandHandler = (args: string) => Promise<void>;

interface SkillCommand {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo: { readonly path: string };
}

type InputHook = (
  event: { text: string; images?: ReadonlyArray<unknown> },
  ctx: { ui: { notify: (message: string, level: string) => void } },
) => Promise<{ action: string; text: string; images?: ReadonlyArray<unknown> } | undefined>;

async function loadHooks(
  commands: ReadonlyArray<SkillCommand> = [],
  argv: ReadonlyArray<string> = [],
) {
  const handlers = new Map<string, unknown>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_COCODE_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\ncocodeMcpExtension(pi)`, {
    process: { env: {}, argv },
    Buffer,
    NodeFSP,
    NodePath,
    stripFrontmatter: (content: string) => content,
    pi: {
      on: (name: string, handler: unknown) => handlers.set(name, handler),
      registerCommand: () => {},
      getCommands: () => commands,
    },
  });
  return handlers;
}

describe("Pi orchestration prompt section", () => {
  it.each([
    {
      name: "on Pi builds without prompt sections",
      events: [
        { systemPrompt: "base" },
        { systemPrompt: "base", systemPromptOptions: {} },
        { systemPrompt: "base", systemPromptOptions: { sections: null } },
      ],
    },
    {
      name: "when an earlier extension forces the system prompt",
      events: [
        {
          systemPrompt: "forced",
          systemPromptOptions: { sections: {}, forceSystemPrompt: "forced" },
        },
      ],
    },
  ])("appends guidance $name", async ({ events }) => {
    const bridge = await loadMcpBridge();
    const hook = bridge.handlers.get("before_agent_start")!;
    for (const event of events) {
      const result = await hook(event, { ui: { notify: assert.fail } });
      assert.isDefined(result);
      assert.isTrue(result!.systemPrompt.startsWith(`${event.systemPrompt}\n\n`));
      assert.include(result!.systemPrompt, "orchestrator_capabilities");
      assert.include(result!.systemPrompt, PULL_REQUEST_LINKING_INSTRUCTIONS);
    }
  });

  it("[control:sync-fix-31540-pi] gates browser instructions in both Pi prompt formats", async () => {
    for (const browserToolsAvailable of [false, true]) {
      const bridge = await loadMcpBridge({ browserToolsAvailable });
      const hook = bridge.handlers.get("before_agent_start");
      if (!hook) throw new Error("Missing prompt hook");
      const context = { ui: { notify: assert.fail } };
      const appended = await hook({ systemPrompt: "base" }, context);
      assert.equal(appended?.systemPrompt.includes("## CoCode browser"), browserToolsAvailable);
      const sections: Record<string, string> = {};
      await hook({ systemPrompt: "base", systemPromptOptions: { sections } }, context);
      assert.equal(JSON.stringify(sections).includes("## CoCode browser"), browserToolsAvailable);
    }
  });
  it("sets the guidance section on Pi builds with prompt sections", async () => {
    const bridge = await loadMcpBridge();
    const sections: Record<string, string> = {};
    const result = await bridge.handlers.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { sections } },
      { ui: { notify: assert.fail } },
    );
    assert.isUndefined(result);
    assert.include(sections.cocode_orchestration, "orchestrator_capabilities");
    assert.include(sections.cocode_orchestration, PULL_REQUEST_LINKING_INSTRUCTIONS);
  });
});

describe("Pi image media types", () => {
  it("relabels a mislabelled image already in history before each model call", async () => {
    const handlers = (await loadHooks()) as Map<
      string,
      (event: {
        messages: ReadonlyArray<unknown>;
      }) => { messages: ReadonlyArray<unknown> } | undefined
    >;
    const png = "iVBORw0KGgoAAAANSUhEUg==";
    const jpeg = "/9j/4AAQSkZJRg==";
    const history = [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/jpeg" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Provider error" }] },
      { role: "user", content: [{ type: "text", text: "Say hi." }] },
    ];

    const result = handlers.get("context")!({ messages: history });

    assert.deepEqual(result?.messages, [
      {
        role: "user",
        content: [
          { type: "text", text: "What colours are in this image?" },
          { type: "image", data: png, mimeType: "image/png" },
          { type: "image", data: jpeg, mimeType: "image/jpeg" },
        ],
      },
      history[1],
      history[2],
    ]);
    assert.isUndefined(handlers.get("context")!({ messages: [history[1], history[2]] }));
  });
});

describe("Pi MCP tool results", () => {
  it("returns mixed screenshot blocks and typed script output without repeating structured text", async () => {
    const content = [
      { type: "text", text: "Browser screenshot" },
      { type: "image", data: "AAAA", mimeType: "image/png", _meta: { private: true } },
      { type: "text", text: "Screenshot captured" },
    ] as const;
    const result = { content, structuredContent: { count: 2 }, _meta: { private: true } };
    const bridge = await loadMcpBridge({ modern: true, result });
    const tool = bridge.tools.find((tool) => tool.name === "mcp__cocode__preview_snapshot")!;
    const output = await tool.execute("snapshot", {});
    assert.deepEqual(output.content, [
      content[0],
      { type: "image", data: "AAAA", mimeType: "image/png" },
      content[2],
    ]);
    assert.deepEqual(output.structuredContent, { content, structuredContent: { count: 2 } });
    assert.deepEqual(tool.outputSchema, {
      type: "object",
      properties: {
        content: { type: "array", items: { type: "object" } },
        structuredContent: { type: "object", properties: { count: { type: "number" } } },
        isError: { type: "boolean" },
        _meta: { type: "object" },
      },
      required: ["content"],
    });
  });

  it.each([false, true])(
    "preserves image-only results and error status, isError=%s",
    async (isError) => {
      const image = { type: "image", data: "AAAA", mimeType: "image/png" };
      const result = { content: [image], isError };
      const bridge = await loadMcpBridge({ result });
      const output = await bridge.tools[0]!.execute("image", {});
      assert.deepEqual(output.content[0], image);
      assert.equal(output.content.length, isError ? 2 : 1);
      if (isError) assert.include(output.content[1]?.text ?? "", "returned an error");
      assert.equal(output.isError, isError ? true : undefined);
      assert.deepEqual(output.structuredContent, result);
    },
  );

  it("uses structured output as model text when content is empty", async () => {
    const result = { content: [], structuredContent: { count: 2 } };
    const bridge = await loadMcpBridge({ result });
    const output = await bridge.tools[0]!.execute("structured", {});
    assert.deepEqual(output.content, [{ type: "text", text: '{"count":2}' }]);
    assert.deepEqual(output.structuredContent, result);
  });
});

describe("Pi MCP tool exposure", () => {
  const discoveryContext = {
    model: { api: "anthropic-messages" },
    ui: { notify: () => undefined },
  };

  it("keeps orchestration direct and optional bridge tools discoverable on modern Pi", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      activatesOnRegistration: true,
    });
    await bridge.handlers.get("session_start")!({ systemPrompt: "" }, discoveryContext);
    const start = bridge.handlers.get("before_agent_start");
    assert.isDefined(start);
    const prompt = await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
    assert.include(prompt?.systemPrompt ?? "", "orchestrator_capabilities");
    assert.equal(bridge.servers.length, 0);
    assert.equal(bridge.tools.length, 8);
    const aliases = [
      `${PI_MCP_HIDDEN_PREFIX}orchestrator_capabilities`,
      `${PI_MCP_HIDDEN_PREFIX}delegate_task`,
      `${PI_MCP_HIDDEN_PREFIX}task_status`,
      `${PI_MCP_HIDDEN_PREFIX}preview_snapshot`,
    ];
    const publicDirect = [
      `${PI_MCP_PUBLIC_PREFIX}orchestrator_capabilities`,
      `${PI_MCP_PUBLIC_PREFIX}delegate_task`,
      `${PI_MCP_PUBLIC_PREFIX}task_status`,
    ];
    assert.sameMembers(bridge.getActiveTools(), [
      "read",
      "tool_search",
      ...publicDirect,
      `${PI_MCP_HIDDEN_PREFIX}preview_snapshot`,
    ]);
    assert.deepEqual(bridge.declaredTools(), publicDirect);
    assert.deepEqual(
      bridge.tools
        .filter((tool) => tool.name.startsWith(PI_MCP_PUBLIC_PREFIX))
        .map((tool) => [tool.name, tool.exposure]),
      [
        [`${PI_MCP_PUBLIC_PREFIX}orchestrator_capabilities`, "direct"],
        [`${PI_MCP_PUBLIC_PREFIX}delegate_task`, "direct"],
        [`${PI_MCP_PUBLIC_PREFIX}task_status`, "direct"],
        [`${PI_MCP_PUBLIC_PREFIX}preview_snapshot`, "deferred"],
      ],
    );
    assert.deepEqual(
      bridge.tools
        .filter((tool) => tool.name.startsWith(PI_MCP_HIDDEN_PREFIX))
        .map((tool) => [tool.name, tool.exposure]),
      aliases.map((name) => [name, "model-only"]),
    );
    const result = await bridge.tools
      .find((tool) => tool.name === `${PI_MCP_PUBLIC_PREFIX}preview_snapshot`)!
      .execute("call-1", { depth: 2 });
    assert.equal(result.content[0]?.text, "browser snapshot");
    assert.equal(bridge.requests.at(-1)?.method, "tools/call");
  });

  it("restores gateway declarations after model switches and older tree loadouts without excluded tools", async () => {
    const bridge = await loadMcpBridge({
      modern: true,
      toolSearchAvailable: true,
      allowsTool: (name) => name !== "mcp__cocode__delegate_task",
    });
    const event = { systemPrompt: "" };
    await bridge.handlers.get("session_start")!(event, discoveryContext);
    const gatewayContext = { model: { api: "openai-completions" }, ui: { notify: assert.fail } };
    await bridge.handlers.get("model_select")!(event, gatewayContext);
    bridge.restoreActiveTools(["read", "mcp__cocode__task_status"]);
    await bridge.handlers.get("session_tree")!(event, gatewayContext);
    assert.deepEqual(bridge.getActiveTools(), [
      "read",
      "mcp__cocode__task_status",
      "tool_search",
      "mcp__cocode__orchestrator_capabilities",
      "mcp__cocode__preview_snapshot",
    ]);
    await bridge.handlers.get("model_select")!(event, discoveryContext);
    assert.equal(
      bridge.tools.find((tool) => tool.name === "mcp__cocode__preview_snapshot")?.exposure,
      "deferred",
    );
    assert.include(bridge.getActiveTools(), "mcp__cocode__preview_snapshot");
  });

  it.each(["legacy Pi", "disabled tool search"])(
    "keeps tool execution available with %s",
    async (mode) => {
      const bridge = await loadMcpBridge({
        modern: mode !== "legacy Pi",
        toolSearchAvailable: mode === "disabled tool search",
        toolSearchDisabled: mode === "disabled tool search",
      });
      if (mode !== "legacy Pi") {
        const start = bridge.handlers.get("session_start");
        await start!({ systemPrompt: "Pi system prompt" }, discoveryContext);
      }
      assert.equal(
        bridge.tools.filter((tool) => tool.name.startsWith(PI_MCP_PUBLIC_PREFIX)).length,
        4,
      );
      assert.isTrue(
        bridge.tools
          .filter((tool) => tool.name.startsWith(PI_MCP_PUBLIC_PREFIX))
          .every((tool) => tool.exposure === undefined || tool.exposure === "direct"),
      );
      const tool = bridge.tools.find((tool) => tool.name === "mcp__cocode__preview_snapshot");
      assert.isDefined(tool);
      const controller = new AbortController();
      const result = await tool!.execute("call-1", { depth: 2 }, controller.signal);
      assert.equal(result.content[0]?.text, "browser snapshot");
      assert.strictEqual(bridge.transports.at(-1)?.signal, controller.signal);
      assert.equal(bridge.transports.at(-1)?.url, "http://fixture.invalid/mcp");
      assert.equal(bridge.transports.at(-1)?.authorization, "Bearer fixture-token");
      assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))), {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "preview_snapshot", arguments: { depth: 2 } },
      });
      assert.isUndefined(tool?.promptSnippet);
      assert.isUndefined(tool?.promptGuidelines);
    },
  );
});

describe("Pi MCP tool schemas", () => {
  it.each([{ type: "object" }, {}])(
    "declares empty properties on object schemas that omit them: %j",
    async (inputSchema) => {
      const bridge = await loadMcpBridge({ inputSchema });
      assert.isAbove(bridge.tools.length, 0);
      for (const tool of bridge.tools) {
        assert.deepEqual(tool.parameters, { type: "object", properties: {} });
      }
    },
  );

  it("records each CoCode schema once on Pi, which keeps hidden alias declarations in the transcript", async () => {
    const inputSchema = {
      type: "object",
      properties: { depth: { type: "number", description: "Snapshot depth" } },
      required: ["depth"],
    };
    const bridge = await loadMcpBridge({
      modern: true,
      inputSchema,
      activatesOnRegistration: true,
    });
    await bridge.handlers.get("session_start")!(
      { systemPrompt: "" },
      { model: { api: "openai-completions" }, ui: { notify: assert.fail } },
    );
    const aliases = bridge.tools.filter((tool) => tool.name.startsWith(PI_MCP_HIDDEN_PREFIX));
    assert.isAbove(aliases.length, 0);
    for (const alias of aliases) {
      const label = alias.name.slice(PI_MCP_HIDDEN_PREFIX.length);
      const publicTool = bridge.tools.find((tool) => tool.name === PI_MCP_PUBLIC_PREFIX + label)!;
      assert.deepEqual(publicTool.parameters, inputSchema);
      assert.deepEqual(alias.parameters, { type: "object", properties: {} });
      assert.equal(alias.description, `Same as ${PI_MCP_PUBLIC_PREFIX}${label}.`);
    }
    await bridge.callModelTool(`${PI_MCP_HIDDEN_PREFIX}preview_snapshot`, { depth: 2 });
    assert.deepEqual(JSON.parse(JSON.stringify(bridge.requests.at(-1))).params, {
      name: "preview_snapshot",
      arguments: { depth: 2 },
    });
  });
});

describe("Pi tool discovery permissions", () => {
  it.each(["approval-required", "auto-accept-edits", "auto"])(
    "allows annotated CoCode reads in %s while gating mutations and replacements",
    async (runtimeMode) => {
      const bridge = await loadMcpBridge({ modern: true, runtimeMode });
      const hook = bridge.handlers.get("tool_call") as unknown as (
        event: { toolName: string; input: unknown },
        ctx: { ui: { confirm: (title: string) => Promise<boolean> } },
      ) => Promise<{ block: true; reason: string } | undefined>;
      const confirmations: string[] = [];
      const ctx = {
        ui: {
          confirm: async (title: string) => {
            confirmations.push(title);
            return false;
          },
        },
      };
      for (const prefix of [PI_MCP_PUBLIC_PREFIX, PI_MCP_HIDDEN_PREFIX]) {
        assert.isUndefined(
          await hook({ toolName: prefix + "orchestrator_capabilities", input: {} }, ctx),
        );
        assert.equal(
          (await hook({ toolName: prefix + "delegate_task", input: {} }, ctx))?.block,
          true,
        );
        assert.equal(
          (await hook({ toolName: prefix + "task_status", input: {} }, ctx))?.block,
          true,
        );
      }
      assert.equal(confirmations.length, 4);
      bridge.setBridgeSourcePath("/user/extensions/replacement.ts");
      assert.equal(
        (await hook({ toolName: "mcp__cocode__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(
        (await hook({ toolName: "mcp__other__orchestrator_capabilities", input: {} }, ctx))?.block,
        true,
      );
      assert.equal(confirmations.length, 6);
    },
  );

  it("allows discovery without confirmation and still gates the discovered tool", async () => {
    type ToolCallHook = (
      event: { toolName: string; input: unknown },
      ctx: {
        signal: AbortSignal;
        ui: {
          confirm: (
            title: string,
            detail: string,
            options: { signal: AbortSignal },
          ) => Promise<boolean>;
        };
      },
    ) => Promise<{ block: true; reason: string } | undefined>;
    let toolCall: ToolCallHook | undefined;
    let searchPath = "builtin:tool-search";
    const source = NodeModule.stripTypeScriptTypes(
      PI_COCODE_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\ncocodeMcpExtension(pi)`, {
      process: { env: { COCODE_PI_RUNTIME_MODE: "approval-required" } },
      pi: {
        on: (name: string, handler: ToolCallHook) => {
          if (name === "tool_call") toolCall = handler;
        },
        registerCommand: () => {},
        getAllTools: () => [{ name: "tool_search", sourceInfo: { path: searchPath } }],
      },
    });
    assert.isDefined(toolCall);
    const confirmations: string[] = [];
    const controller = new AbortController();
    const ctx = {
      signal: controller.signal,
      ui: {
        confirm: async (title: string, _detail: string, options: { signal: AbortSignal }) => {
          assert.strictEqual(options.signal, controller.signal);
          confirmations.push(title);
          return false;
        },
      },
    };
    for (const builtinPath of ["builtin:tool-search", "<builtin:tool-search>"]) {
      searchPath = builtinPath;
      assert.isUndefined(
        await toolCall!({ toolName: "tool_search", input: { query: "preview_snapshot" } }, ctx),
      );
    }
    assert.equal(confirmations.length, 0);
    const result = await toolCall!({ toolName: "mcp__cocode__preview_snapshot", input: {} }, ctx);
    assert.equal(result?.block, true);
    assert.deepEqual(confirmations, ["Allow mcp__cocode__preview_snapshot?"]);

    searchPath = "/extensions/custom-search.ts";
    const replaced = await toolCall!({ toolName: "tool_search", input: {} }, ctx);
    assert.equal(replaced?.block, true);
    assert.equal(confirmations.at(-1), "Allow tool_search?");
  });

  it("gives long inputs that differ past the shown text different confirmation details", async () => {
    const bridge = await loadMcpBridge({ runtimeMode: "approval-required" });
    const hook = bridge.handlers.get("tool_call") as unknown as (
      event: { toolName: string; input: unknown },
      ctx: { ui: { confirm: (title: string, detail: string) => Promise<boolean> } },
    ) => Promise<{ block: true; reason: string } | undefined>;
    const details: string[] = [];
    const ctx = {
      ui: {
        confirm: async (_title: string, detail: string) => {
          details.push(detail);
          return true;
        },
      },
    };
    const filler = "a".repeat(4_100);
    await hook({ toolName: "bash", input: { command: filler + "\necho one" } }, ctx);
    await hook({ toolName: "bash", input: { command: filler + "\necho two" } }, ctx);
    await hook({ toolName: "bash", input: { command: "ls" } }, ctx);
    const [first, second, short] = details;
    assert.equal(first!.slice(0, 4_000), second!.slice(0, 4_000));
    assert.notEqual(first, second);
    assert.match(first!, /\n\.\.\. \d+ more characters not shown \(sha256 [0-9a-f]{64}\)$/);
    assert.equal(short, JSON.stringify({ command: "ls" }, null, 2));
  });
});

async function loadRequestHook() {
  const handlers = new Map<string, RequestHook>();
  const commands = new Map<string, CommandHandler>();
  const source = NodeModule.stripTypeScriptTypes(
    PI_COCODE_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
      "export default async function",
      "async function",
    ),
  );
  await NodeVM.runInNewContext(`${source}\ncocodeMcpExtension(pi)`, {
    process: { env: {} },
    pi: {
      on: (name: string, handler: RequestHook) => handlers.set(name, handler),
      registerCommand: (name: string, options: { handler: CommandHandler }) =>
        commands.set(name, options.handler),
    },
  });
  const hook = handlers.get("before_provider_request");
  const setServiceTier = commands.get(PI_COCODE_SERVICE_TIER_COMMAND);
  assert.isDefined(hook);
  assert.isDefined(setServiceTier);
  return Object.assign(hook!, { setServiceTier: setServiceTier! });
}

describe("Pi service tier", () => {
  it("[control:sync-fix-40919] sets speed for Anthropic Fast and clears it on Standard", async () => {
    const hook = await loadRequestHook();
    const sol = {
      provider: "columbia-codex",
      serviceTiers: [{ id: "priority" }, { id: "ultrafast" }],
    };
    const payload = { model: "gpt-6.1-sol", reasoning: { effort: "high" } };
    assert.isUndefined(hook({ payload }, { model: sol }));

    await hook.setServiceTier("priority");
    assert.deepEqual(hook({ payload }, { model: sol }), { ...payload, service_tier: "priority" });

    await hook.setServiceTier("ultrafast");
    assert.equal(hook({ payload }, { model: sol })?.service_tier, "ultrafast");
    const fastOnly = { provider: "columbia-codex", serviceTiers: [{ id: "priority" }] };
    assert.isUndefined(hook({ payload }, { model: fastOnly }));
    assert.isUndefined(hook({ payload }, { model: { provider: "anthropic" } }));

    const opus = { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" };
    const request = { payload: { model: opus.id, messages: [] } };
    await hook.setServiceTier("priority");
    assert.deepEqual(hook(request, { model: { ...opus, serviceTiers: [{ id: "priority" }] } }), {
      ...request.payload,
      service_tier: "priority",
    });
    await hook.setServiceTier("fast");
    assert.deepEqual(hook(request, { model: opus }), { ...request.payload, speed: "fast" });
    assert.isUndefined(hook(request, { model: { ...opus, serviceTiers: [] } }));
    assert.isUndefined(hook(request, { model: { ...opus, serviceTiers: [{ id: "priority" }] } }));
    const sonnet = { provider: "anthropic", id: "claude-sonnet-4", api: "anthropic-messages" };
    const sonnetRequest = { payload: { model: sonnet.id, messages: [] } };
    assert.isUndefined(hook(sonnetRequest, { model: sonnet }));
    const advertisedFast = { ...sonnet, serviceTiers: [{ id: "fast" }] };
    assert.deepEqual(hook(sonnetRequest, { model: advertisedFast }), {
      ...sonnetRequest.payload,
      speed: "fast",
    });

    await hook.setServiceTier("");
    assert.isUndefined(hook({ payload }, { model: sol }));
    assert.isUndefined(hook(request, { model: opus }));
  });
});

describe("Pi upstream output-budget workaround", () => {
  it.each(["max_tokens", "max_completion_tokens"])(
    "caps %s without changing the conversation or tools",
    async (key) => {
      const hook = await loadRequestHook();
      const payload = {
        model: "moonshotai/kimi-k2.6",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read" } }],
        [key]: 231_969,
      };
      const result = hook({ payload }, { model: { provider: "openrouter" } });
      assert.equal(result?.[key], 32_768);
      assert.strictEqual(result?.messages, payload.messages);
      assert.strictEqual(result?.tools, payload.tools);
      assert.equal(result?.model, payload.model);
      assert.equal(payload[key], 231_969);
    },
  );
});

async function loadInputHook(commands: ReadonlyArray<SkillCommand>) {
  const handlers = await loadHooks(commands);
  const hook = handlers.get("input");
  assert.isDefined(hook);
  return hook as InputHook;
}

describe("Pi skill references", () => {
  it("loads every selected skill once while preserving inline prose, whitespace, and images", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-skill-mentions-"));
    try {
      const alpha = NodePath.join(directory, "alpha.md");
      const beta = NodePath.join(directory, "beta.md");
      await NodeFSP.writeFile(alpha, "ALPHA_INSTRUCTIONS");
      await NodeFSP.writeFile(beta, "BETA_INSTRUCTIONS");
      const hook = await loadInputHook([
        { name: "skill:alpha", source: "skill", sourceInfo: { path: alpha } },
        { name: "skill:beta", source: "skill", sourceInfo: { path: beta } },
      ]);
      const text =
        "Please use the $alpha philosophy，＄beta。 And $alpha.\n```ts\n  const x = 1;\n```";
      const images = [{ type: "image", data: "fixture" }];
      const result = await hook({ text, images }, { ui: { notify: assert.fail } });
      assert.equal(result?.action, "transform");
      assert.isTrue(result?.text.startsWith(text + "\n\n"));
      assert.equal(result?.text.split("ALPHA_INSTRUCTIONS").length, 2);
      assert.equal(result?.text.split("BETA_INSTRUCTIONS").length, 2);
      assert.include(result?.text ?? "", `References are relative to ${directory}.`);
      assert.strictEqual(result?.images, images);
      const punctuation = await hook(
        { text: "Use $beta, then continue" },
        { ui: { notify: assert.fail } },
      );
      assert.include(punctuation?.text ?? "", "BETA_INSTRUCTIONS");
      const fullWidthOnly = await hook({ text: "＄beta" }, { ui: { notify: assert.fail } });
      assert.include(fullWidthOnly?.text ?? "", "BETA_INSTRUCTIONS");
      const bold = await hook({ text: "Use **$beta** now" }, { ui: { notify: assert.fail } });
      assert.include(bold?.text ?? "", "BETA_INSTRUCTIONS");
    } finally {
      await NodeFSP.rm(directory, { recursive: true });
    }
  });

  it("leaves unknown references and native skill commands for Pi", async () => {
    const hook = await loadInputHook([
      { name: "skill:alpha", source: "skill", sourceInfo: { path: "/unused" } },
      ...["40mn", "1bn", "50-100k"].map((name) => ({
        name: "skill:" + name,
        source: "skill",
        sourceInfo: { path: "/unused" },
      })),
    ]);
    for (const text of [
      "Explain $HOME",
      "The budget is $40mn, then £1bn or $50-100k.",
      "/skill:alpha use $alpha",
      "Hello",
      "$missing",
      "Use ($alpha)",
      "Use the formula $alpha$ here.",
    ]) {
      assert.isUndefined(await hook({ text }, { ui: { notify: assert.fail } }));
    }
  });
});

describe("Pi background compaction", () => {
  type CompactionCommand = (args: string, ctx?: unknown) => unknown;
  type Handler = (event: unknown, ctx: unknown) => unknown;
  const load = async (settings?: Record<string, unknown>) => {
    const handlers = new Map<string, Handler>();
    const commands = new Map<string, CompactionCommand>();
    const source = NodeModule.stripTypeScriptTypes(
      PI_COCODE_MCP_EXTENSION_SOURCE.replace(/^import .*;$/gm, "").replace(
        "export default async function",
        "async function",
      ),
    );
    await NodeVM.runInNewContext(`${source}\ncocodeMcpExtension(pi)`, {
      process: { env: {} },
      Buffer,
      pi: {
        on: (name: string, handler: Handler) => handlers.set(name, handler),
        registerCommand: (name: string, options: { handler: CompactionCommand }) =>
          commands.set(name, options.handler),
        ...(settings === undefined ? {} : { getSettings: () => settings }),
      },
    });
    return { handlers, commands };
  };

  it("reports where Pi compacts for the current model", async () => {
    const big = { provider: "openai", id: "big", contextWindow: 500_000 };
    const reported = async (settings: Record<string, unknown> | undefined) => {
      const { handlers, commands } = await load(settings);
      const statuses: Array<[string, string | undefined]> = [];
      const ctx = {
        model: big,
        ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
      };
      requirePresent(handlers.get("agent_start"))({}, ctx);
      assert.deepEqual(statuses, []);
      await requirePresent(commands.get(PI_COCODE_COMPACTION_POINT_COMMAND))("", ctx);
      requirePresent(handlers.get("model_select"))(
        { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
        { ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) } },
      );
      assert.isTrue(statuses.every(([key]) => key === PI_COCODE_COMPACTION_POINT_STATUS));
      return statuses.map(([, text]) => (text === undefined ? undefined : JSON.parse(text)));
    };
    assert.deepEqual(await reported({}), [
      { model: "openai/big", tokens: 500_000 - 16_384 },
      { model: "openai/small", tokens: 32_000 - 16_384 },
    ]);
    assert.deepEqual(await reported({ compaction: { reserveTokens: 8_000 } }), [
      { model: "openai/big", tokens: 492_000 },
      { model: "openai/small", tokens: 24_000 },
    ]);
    assert.deepEqual(
      await reported({
        compaction: {
          reserveTokens: 8_000,
          modelOverrides: { "openai/big": { reserveTokens: 400_000 } },
        },
      }),
      [
        { model: "openai/big", tokens: 100_000 },
        { model: "openai/small", tokens: 24_000 },
      ],
    );
    assert.deepEqual(await reported({ compaction: { enabled: false } }), [undefined, undefined]);
    assert.deepEqual(await reported(undefined), [undefined, undefined]);

    const { handlers, commands } = await load({});
    const statuses: Array<[string, string | undefined]> = [];
    const ctx = {
      model: big,
      ui: { setStatus: (key: string, text?: string) => statuses.push([key, text]) },
    };
    const command = requirePresent(commands.get(PI_COCODE_COMPACTION_POINT_COMMAND));
    await command("", ctx);
    await command("off", ctx);
    requirePresent(handlers.get("agent_start"))({}, ctx);
    assert.deepEqual(statuses.at(-1), [PI_COCODE_COMPACTION_POINT_STATUS, undefined]);
    assert.equal(statuses.length, 2);
  });

  it("uses a prepared compaction only while its cut is still current", async () => {
    const { handlers, commands } = await load({});
    const prepared = {
      sessionFile: "/s/live.jsonl",
      model: "openai/big",
      leafId: "e3",
      summary: "Earlier work",
      firstKeptEntryId: "e2",
      tokensBefore: 100_000,
      estimatedTokensAfter: 20_000,
      usage: { input: 90_000, output: 2_000, cost: { total: 0.4 } },
      details: { readFiles: [] },
    };
    const hand = (value?: unknown) =>
      requirePresent(commands.get(PI_COCODE_PREPARED_COMPACTION_COMMAND))(
        value === undefined ? "" : Buffer.from(JSON.stringify(value)).toString("base64"),
      );
    const entry = (id: string, type = "message") => ({ id, type });
    const branch = [entry("e1"), entry("e2"), entry("e3"), entry("e4")];
    const compact = (
      overrides: {
        branchEntries?: ReadonlyArray<ReturnType<typeof entry>>;
        customInstructions?: string;
        sessionFile?: string;
        tokensBefore?: number;
        settings?: { reserveTokens?: number };
        modelId?: string;
      } = {},
    ) =>
      requirePresent(handlers.get("session_before_compact"))(
        {
          preparation: {
            firstKeptEntryId: "e4",
            tokensBefore: overrides.tokensBefore ?? 150_000,
            settings: overrides.settings ?? { reserveTokens: 16_384 },
          },
          branchEntries: overrides.branchEntries ?? branch,
          customInstructions: overrides.customInstructions,
          reason: "threshold",
        },
        {
          model: { provider: "openai", id: overrides.modelId ?? "big", contextWindow: 200_000 },
          sessionManager: { getSessionFile: () => overrides.sessionFile ?? prepared.sessionFile },
        },
      );

    assert.isUndefined(compact());
    await hand(prepared);
    for (const stale of [
      { sessionFile: "/s/other.jsonl" },
      { branchEntries: [entry("e1"), entry("e2"), entry("e5")] },
      { branchEntries: [...branch, entry("c1", "compaction")] },
      {
        branchEntries: [
          ...branch,
          { ...entry("edit", "context_edit"), targetId: "e1", replacement: null },
        ],
      },
      { customInstructions: "Focus on tests" },
      { modelId: "small" },
      { tokensBefore: 270_000 },
      { tokensBefore: Number.NaN },
      { settings: {} },
    ]) {
      assert.isUndefined(compact(stale), JSON.stringify(stale));
    }
    assert.deepEqual(compact(), {
      compaction: {
        summary: "Earlier work",
        firstKeptEntryId: "e2",
        tokensBefore: 150_000,
        usage: prepared.usage,
        details: { readFiles: [] },
      },
    });
    requirePresent(handlers.get("session_compact"))({}, {});
    assert.isUndefined(compact());
    await hand(prepared);
    await hand();
    assert.isUndefined(compact());
    let status: string | undefined;
    const ui = {
      setStatus: (_key: string, text?: string) => {
        status = text;
      },
    };
    await requirePresent(commands.get(PI_COCODE_COMPACTION_POINT_COMMAND))("", { ui });
    await hand(prepared);
    requirePresent(handlers.get("model_select"))(
      { model: { provider: "openai", id: "small", contextWindow: 32_000 } },
      { ui },
    );
    assert.isTrue(JSON.parse(requirePresent(status)).cleared);
    assert.isUndefined(compact());
    await hand(prepared);
    requirePresent(handlers.get("session_shutdown"))({ reason: "reload" }, { ui });
    assert.deepEqual(JSON.parse(requirePresent(status)), { tokens: 0, cleared: true });
    assert.isUndefined(compact());
    await hand(prepared);
    await requirePresent(commands.get(PI_COCODE_COMPACTION_POINT_COMMAND))("off", { ui });
    assert.isUndefined(compact());
  });
});
