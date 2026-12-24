import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { TextGeneratorConfig } from "@cocode/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";

import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import * as TextGenerators from "./TextGenerators.ts";

const ID = ProviderInstanceId.make("router");

const layer = (generator: Partial<TextGeneratorConfig>, policy?: ManagedPolicySummary) =>
  TextGenerators.layer.pipe(
    Layer.provideMerge(
      ServerSettings.layerTest(
        {
          textGenerators: {
            [ID]: { kind: "openaiCompatible", baseUrl: "https://api.test/v1", ...generator },
          },
        },
        policy,
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );

const request = {
  operation: "generateThreadTitle",
  cwd: "/unused",
  prompt: "Name this thread.",
  outputSchema: Schema.Struct({ title: Schema.String }),
  modelSelection: { instanceId: ID, model: "some/model" },
} as const;

it.effect.each([
  {
    kind: "openaiCompatible",
    path: "/v1/chat/completions",
    auth: ["authorization", "Bearer secret"],
    reply: { choices: [{ message: { content: '{"title":"Fix login"}' } }] },
  },
  {
    kind: "anthropic",
    path: "/v1/messages",
    auth: ["x-api-key", "secret"],
    reply: { content: [{ type: "text", text: '{"title":"Fix login"}' }] },
  },
] as const)("$kind generates structured text with its API's request shape", (api) =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe(api.path);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get(api.auth[0])).toBe(api.auth[1]);
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("some/model");
      expect(body.messages).toEqual([{ role: "user", content: "Name this thread." }]);
      return Response.json(api.reply);
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ kind: api.kind, apiKey: "secret" })),
    );
    const run = yield* generators.runner(ID);
    expect(run).toBeDefined();
    const result = yield* run!(request).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(result).toEqual({ title: "Fix login" });
    expect(yield* generators.runner(ProviderInstanceId.make("codex"))).toBeUndefined();

    upstream.mockResolvedValueOnce(
      Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 }),
    );
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toMatch(/rejected the API key: Incorrect API key provided$/);
  }),
);

it.effect(
  "[control:sync-generator-client] sends generation through the configured server client",
  () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const client = HttpClient.make((req) => {
        requests.push(req.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            req,
            Response.json({
              choices: [{ message: { content: JSON.stringify({ title: "Selected client" }) } }],
            }),
          ),
        );
      });
      const generators = yield* TextGenerators.TextGenerators.pipe(
        Effect.provide(
          TextGenerators.layer.pipe(
            Layer.provide(
              ServerSettings.layerTest({
                textGenerators: {
                  [ID]: {
                    kind: "openaiCompatible",
                    baseUrl: "https://api.test/v1",
                    apiKey: "test",
                  },
                },
              }),
            ),
            Layer.provide(
              Layer.mergeAll(
                NodeServices.layer,
                NodeCrypto.layerSecureRandom,
                Layer.succeed(HttpClient.HttpClient, client),
              ),
            ),
          ),
        ),
      );
      const run = yield* generators.runner(ID);
      if (run === undefined) return expect.fail("Missing generator");
      const result = yield* run(request).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          async () => new Response(null, { status: 503 }),
        ),
      );
      expect(result).toEqual({ title: "Selected client" });
      expect(requests).toEqual(["https://api.test/v1/chat/completions"]);
    }),
);

it.effect("a turned-off text generator fails instead of calling its API", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>();
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ enabled: false, label: "OpenRouter" })),
    );
    const run = yield* generators.runner(ID);
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toBe("OpenRouter is off. Turn it on in Settings → Providers.");
    expect(upstream).not.toHaveBeenCalled();
  }),
);

it.effect(
  "[control:int-text-generator-destination] only reuses the saved key at its saved endpoint",
  () =>
    Effect.gen(function* () {
      const seen: Array<{ url: string; auth: string | null }> = [];
      const upstream = vi.fn<typeof fetch>(async (url, init) => {
        seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
        return String(url).endsWith("/chat/completions")
          ? Response.json({
              model: JSON.parse(String(init?.body)).model,
              choices: [{ finish_reason: "stop", message: { content: "OK" } }],
            })
          : Response.json({ data: [{ id: "model-a" }] });
      });
      const generators = yield* TextGenerators.TextGenerators.pipe(
        Effect.provide(layer({ apiKey: "saved-key" })),
      );
      const list = (id: string, config: Partial<TextGeneratorConfig>) =>
        generators
          .listModels({
            id: ProviderInstanceId.make(id),
            config: {
              kind: "openaiCompatible",
              baseUrl: "https://new.test/v1",
              apiKey: "",
              enabled: true,
              ...config,
            },
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect((yield* list("draft", { apiKey: "typed-key" })).models).toEqual([
        { id: "model-a", name: "model-a" },
      ]);
      yield* list(ID, { apiKey: SECRET_REDACTED, baseUrl: "https://api.test/v1" });
      yield* list(ID, { apiKey: SECRET_REDACTED });
      expect(seen).toEqual([
        { url: "https://new.test/v1/models", auth: "Bearer typed-key" },
        { url: "https://api.test/v1/models", auth: "Bearer saved-key" },
        { url: "https://new.test/v1/models", auth: null },
      ]);

      // Listing alone proves nothing about the key on some APIs; a test asks the model itself.
      const tested = yield* generators
        .listModels({ id: ID, test: true, model: "chosen/model" })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(tested.testedModel).toBe("chosen/model");
      expect(seen.at(-1)).toEqual({
        url: "https://api.test/v1/chat/completions",
        auth: "Bearer saved-key",
      });

      const managed = yield* TextGenerators.TextGenerators.pipe(
        Effect.provide(
          layer(
            { apiKey: "saved-key" },
            {
              organization: "Example Corp",
              lockedSettings: [],
              limits: {
                providers: {
                  allowedDrivers: [ProviderDriverKind.make("codex")],
                  lockedInstanceFields: {},
                },
              },
            },
          ),
        ),
      );
      const requestsBefore = seen.length;
      const refused = yield* managed
        .listModels({
          id: ProviderInstanceId.make("draft"),
          config: {
            kind: "openaiCompatible",
            baseUrl: "https://new.test/v1",
            apiKey: "k",
            enabled: true,
          },
          test: true,
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
      expect(refused.detail).toBe("Your organization's provider policy turns off text generators.");
      expect(seen).toHaveLength(requestsBefore);
    }),
);

it.effect("accepts null optional model names and content text", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/messages") {
        return Response.json({
          stop_reason: "end_turn",
          content: [
            { type: "thinking", text: null },
            { type: "text", text: '{"title":"Fix login"}' },
          ],
        });
      }
      return String(url).includes("anthropic.test")
        ? Response.json({ data: [{ id: "claude-sonnet", display_name: null }], has_more: false })
        : Response.json({ data: [{ id: "gpt-4o", name: null }] });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ kind: "anthropic", apiKey: "secret" })),
    );
    const openAIModels = yield* generators
      .listModels({
        id: ProviderInstanceId.make("openai-draft"),
        config: {
          kind: "openaiCompatible",
          baseUrl: "https://openai.test/v1",
          apiKey: "secret",
          enabled: true,
        },
      })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(openAIModels.models).toEqual([{ id: "gpt-4o", name: "gpt-4o" }]);

    const anthropicModels = yield* generators
      .listModels({
        id: ProviderInstanceId.make("anthropic-draft"),
        config: {
          kind: "anthropic",
          baseUrl: "https://anthropic.test/v1",
          apiKey: "secret",
          enabled: true,
        },
      })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(anthropicModels.models).toEqual([{ id: "claude-sonnet", name: "claude-sonnet" }]);

    const run = yield* generators.runner(ID);
    const result = yield* run!(request).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(result).toEqual({ title: "Fix login" });
  }),
);

it.effect.each([
  {
    name: "skips gemini and minimax substrings",
    models: ["gemini-2.5-pro", "minimax-m2.5", "gpt-4o-mini"],
    expected: "gpt-4o-mini",
  },
  {
    name: "skips words that only contain a small token",
    models: ["minicpm-v2", "nanobots", "flashlight", "haikus", "gemini-2.5-flash"],
    expected: "gemini-2.5-flash",
  },
  {
    name: "falls back to the first model",
    models: ["gemini-2.5-pro", "minimax-m2.5"],
    expected: "gemini-2.5-pro",
  },
])("picks the right automatic test model: $name", ({ models, expected }) =>
  Effect.gen(function* () {
    let sentModel: string | undefined;
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/chat/completions")) {
        sentModel = JSON.parse(String(init?.body)).model;
        return Response.json({
          model: sentModel,
          choices: [{ finish_reason: "stop", message: { content: "OK" } }],
        });
      }
      return Response.json({ data: models.map((id) => ({ id })) });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "secret" })),
    );
    const tested = yield* generators
      .listModels({ id: ID, test: true })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(tested.testedModel).toBe(expected);
    expect(sentModel).toBe(expected);
  }),
);
