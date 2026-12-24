import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as TestSourceControlHost from "@cocode/source-control-testing/TestSourceControlHost";
import { assert, it } from "@effect/vitest";
import type { ModelSelection } from "@cocode/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as SpeechPostProcessing from "./postProcessing.ts";

const textGenerationSelection = {
  instanceId: ProviderInstanceId.make("fakeapi"),
  model: "fake-model",
};
const acpSelection = { instanceId: ProviderInstanceId.make("acp_local"), model: "default" };

it.effect("cleanup pinned to a provider that cannot generate text uses the text model", () =>
  Effect.gen(function* () {
    const used = yield* Ref.make<ModelSelection | null>(null);
    const layerSettings = ServerSettings.layerTest({
      providerInstances: {
        [acpSelection.instanceId]: {
          driver: "acpRegistry",
          enabled: true,
          config: { source: "local", commandPath: "acp-agent" },
        },
      },
      textGenerators: {
        [textGenerationSelection.instanceId]: {
          kind: "openaiCompatible",
          baseUrl: "http://127.0.0.1:18999/v1",
          enabled: true,
        },
      },
      textGenerationModelSelection: textGenerationSelection,
      speechPostProcessingModelSelection: acpSelection,
    });
    const layerTextGeneration = Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (base) =>
        TextGeneration.TextGeneration.of({
          ...base,
          generateTranscriptionPostProcessing: (input: { modelSelection: ModelSelection }) =>
            Ref.set(used, input.modelSelection).pipe(Effect.as({ transcription: "Hello, world." })),
        }),
      ),
    ).pipe(
      Layer.provide(TextGeneration.layer),
      Layer.provide(
        Layer.mergeAll(
          ProviderInstanceRegistry.layerEmpty,
          ProviderInstallationGate.layer,
          Layer.effect(
            SourceControlProviderRegistry.SourceControlProviderRegistry,
            SourceControlProviderRegistry.makeWithProviders([]),
          ).pipe(
            Layer.provide(
              Layer.mergeAll(
                VcsDriverRegistry.layer.pipe(
                  Layer.provide(VcsProcess.layer),
                  Layer.provide(ProcessRunner.layer),
                ),
                TestSourceControlHost.layer(),
              ),
            ),
          ),
        ),
      ),
      Layer.provide(layerSettings),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-speech-post-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    );
    const layer = SpeechPostProcessing.layer.pipe(
      Layer.provide(layerTextGeneration),
      Layer.provide(
        ProviderRegistryMock.layer([
          {
            instanceId: acpSelection.instanceId,
            driver: ProviderDriverKind.make("acpRegistry"),
            enabled: true,
            installed: true,
            version: "test",
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-11-17T12:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
            supportsTextGeneration: false,
          },
        ]),
      ),
      Layer.provide(layerSettings),
      Layer.provide(NodeServices.layer),
    );
    yield* Effect.gen(function* () {
      const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
      yield* postProcessing.process({
        options: {
          speechCustomWords: [],
          speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
        },
        transcript: "um hello world",
        draft: { text: "", selection: { start: 0, end: 0 } },
      });
    }).pipe(Effect.provide(layer));
    const selection = yield* Ref.get(used);
    assert.deepStrictEqual(
      { instanceId: selection?.instanceId, model: selection?.model },
      textGenerationSelection,
    );
  }),
);
