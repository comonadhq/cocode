import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { HtmlToolkit } from "./toolkits/html/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";

it("[control:int-tool-schema-null] drops JSON noise, merges tagged unions, and keeps null on nullable fields", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      note: Schema.optional(Schema.String),
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { anyOf: [{ type: "string" }, { type: "null" }] },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      note: { type: "string" },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        anyOf: [
          {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["url", "number"] },
              url: { type: "string" },
              number: { type: "integer" },
            },
            required: ["kind"],
          },
          { type: "null" },
        ],
      },
    },
    required: ["beforeRunId", "every"],
  });

  const decode = Schema.decodeUnknownSync(tool.parametersSchema);
  expect(decode({ beforeRunId: null, every: { ms: 1 }, threadId: null, target: null })).toEqual({
    beforeRunId: null,
    every: { ms: 1 },
    threadId: null,
    target: null,
  });
  expect(() => decode({ beforeRunId: null, every: { ms: 1 }, note: null })).toThrow(
    "Expected string | undefined",
  );
});

const advertisedOptions = (
  tool: Parameters<typeof advertisedJsonSchema>[0],
  path: ReadonlyArray<string>,
) => {
  let node: unknown = advertisedJsonSchema(tool);
  for (const key of path) {
    node =
      typeof node === "object" && node !== null && "properties" in node
        ? (node as { properties?: Record<string, unknown> }).properties?.[key]
        : undefined;
  }
  return node;
};

const optionObjectMap = {
  type: "object",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
};

it("advertises target.options and modelSelection.options as an object map, not an array-or-object union", () => {
  const delegate = advertisedOptions(OrchestratorToolkit.tools.delegate_task, [
    "target",
    "options",
  ]);
  expect(delegate).toEqual({
    description:
      "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    ...optionObjectMap,
  });
  expect(delegate).not.toHaveProperty("anyOf");

  for (const tool of [
    ProjectToolkit.tools.cocode_thread_launch,
    ThreadToolkit.tools.cocode_thread_configure,
  ]) {
    const options = advertisedOptions(tool, ["modelSelection", "options"]);
    expect(options, tool.name).toMatchObject({ type: "object" });
    expect(options, tool.name).not.toHaveProperty("anyOf");
    expect(options, tool.name).not.toHaveProperty("items");
  }
});

it("[control:sync-fix-52734] advertises the complete document requirement for both HTML file inputs", () => {
  for (const tool of [HtmlToolkit.tools.html_preview, HtmlToolkit.tools.html_render]) {
    expect(advertisedOptions(tool, ["path"])).toMatchObject({
      type: "string",
      description: expect.stringContaining("full HTML document"),
    });
    expect(advertisedOptions(tool, ["html"])).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 512_000,
    });
  }
});

it("[control:sync-fix-52562] advertises instanceId as a required string wherever an agent picks a model", () => {
  for (const [tool, key] of [
    [ProjectToolkit.tools.cocode_thread_launch, "modelSelection"],
    [ThreadToolkit.tools.cocode_thread_configure, "modelSelection"],
    [ProjectToolkit.tools.cocode_project_create, "defaultModelSelection"],
    [ProjectToolkit.tools.cocode_project_update, "defaultModelSelection"],
  ] as const) {
    const selection = advertisedOptions(tool, [key]);
    const shape =
      typeof selection === "object" &&
      selection !== null &&
      "anyOf" in selection &&
      Array.isArray(selection.anyOf)
        ? selection.anyOf.find(
            (part: unknown) => typeof part === "object" && part !== null && "properties" in part,
          )
        : selection;
    expect(shape, tool.name).toMatchObject({
      properties: { instanceId: { type: "string" }, model: { type: "string" } },
      required: ["instanceId", "model"],
    });
    expect(shape, tool.name).not.toHaveProperty("properties.provider");

    const fields: Record<string, Schema.Codec<unknown, unknown>> = tool.parametersSchema.fields;
    const field = fields[key];
    if (!field) throw new Error("Missing model selection");
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(field));
    expect(() => decode({ model: "test" })).toThrow();
    expect(decode({ provider: "codex", model: "gpt-6-astra" }), tool.name).toEqual({
      instanceId: "codex",
      model: "gpt-6-astra",
    });
  }
});

it("tells agents which attachment ids cocode_thread_launch accepts", () => {
  expect(
    advertisedOptions(ProjectToolkit.tools.cocode_thread_launch, ["attachments"]),
  ).toMatchObject({
    description: expect.stringContaining("cocode_attachment_prepare_upload"),
  });
});

it("advertises null for cocode_queue beforeRunId, which moves a queued message to the end", () => {
  const schema = advertisedJsonSchema(ThreadToolkit.tools.cocode_queue) as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.beforeRunId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});

it("advertises null for the nested model selection ids cocode_thread_import accepts as null", () => {
  expect(
    advertisedOptions(ProjectToolkit.tools.cocode_thread_import, ["modelSelection"]),
  ).toMatchObject({
    properties: {
      provider: { anyOf: [{ type: "string" }, { type: "null" }] },
      instanceId: { anyOf: [{ type: "string" }, { type: "null" }] },
      model: { type: "string" },
    },
    required: ["model"],
  });
});
