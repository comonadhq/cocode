import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ProjectId } from "@cocode/contracts/baseSchemas";
import { TextGenerationError } from "@cocode/contracts/git";
import type { ModelSelection } from "@cocode/contracts/modelSelection";
import type { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import {
  type ServerProvider,
  isProviderAvailable,
  isProviderTextGenerationCapable,
} from "@cocode/contracts/server";
import {
  type ServerSettings as ServerSettingsValue,
  resolveProjectProviderInstanceEnabled,
} from "@cocode/contracts/settings";
import * as DateTime from "effect/DateTime";
import { exhaustedUsageWindow } from "@cocode/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@cocode/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderTextGeneration } from "@cocode/provider-core/server/textGeneration";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@cocode/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@cocode/provider-core/server/textGenerationOperations";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@cocode/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "cocode/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing"
  | "generateSharedContextProposals";

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

export const isReadyForTextGeneration = (
  provider: ServerProvider,
  settings: ServerSettingsValue,
  nowMs: number,
  model: string,
  projectId: ProjectId | null = null,
): boolean =>
  provider.enabled &&
  resolveProjectProviderInstanceEnabled(settings, projectId, provider.instanceId) &&
  provider.installed &&
  provider.auth.status !== "unauthenticated" &&
  provider.status !== "error" &&
  isProviderAvailable(provider) &&
  isProviderTextGenerationCapable(provider) &&
  !exhaustedUsageWindow(provider, nowMs, model);

export type TextGenerationTarget =
  | {
      readonly kind: "text-generator";
      readonly selection: ModelSelection;
      readonly runner: TextGenerationOperations.Runner;
    }
  | {
      readonly kind: "provider";
      readonly selection: ModelSelection;
      readonly provider: ServerProvider | undefined;
    };

export const makeTargetResolver = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGenerators = yield* TextGenerators.TextGenerators;
  return Effect.fn("TextGeneration.resolveTarget")(function* (
    operation: TextGenerationOp,
    requested: ModelSelection,
    projectId: ProjectId | null = null,
  ) {
    const textGenerator = yield* textGenerators.runner(requested.instanceId);
    if (textGenerator !== undefined && operation !== "generateReviewGuide") {
      return {
        kind: "text-generator",
        selection: requested,
        runner: textGenerator,
      } satisfies TextGenerationTarget;
    }
    const instances = yield* registry.listInstances;
    const snapshots = yield* Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot);
    const investigates = (instanceId: string) =>
      instances.some(
        (instance) => instance.instanceId === instanceId && instance.investigatesCheckout === true,
      );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const selected = snapshots.find((provider) => provider.instanceId === requested.instanceId);
    const selectedDisabled = selected?.enabled === false;
    const cannotInvestigate =
      operation === "generateReviewGuide" &&
      (textGenerator !== undefined ||
        (selected !== undefined && !investigates(selected.instanceId)));
    // Only a failed probe counts: a pending one is also not installed yet.
    const unusable =
      cannotInvestigate ||
      selectedDisabled ||
      (selected?.enabled === true &&
        (!isProviderTextGenerationCapable(selected) ||
          selected.models.find((model) => model.slug === requested.model)
            ?.supportsTextGeneration === false ||
          (selected.status === "error" &&
            (!selected.installed || selected.auth.status === "unauthenticated"))));
    let selection = requested;
    if (unusable || exhaustedUsageWindow(selected, now, requested.model)) {
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Could not read fallback model settings.",
              cause,
            }),
        ),
      );
      const rejected = selection;
      const fallbackWhere = (sameInstance: boolean) =>
        fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) => {
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            return (
              (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
              provider !== undefined &&
              isReadyForTextGeneration(provider, settings, now, model, projectId) &&
              provider.models.find((candidate) => candidate.slug === model)
                ?.supportsTextGeneration !== false &&
              (operation !== "generateReviewGuide" || investigates(instanceId))
            );
          },
          { defaultModelSelection: settings.defaultModelSelection },
        );
      // Another instance first; the rejected instance's other models only when none qualifies.
      selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
    }
    if (cannotInvestigate && selection.instanceId === requested.instanceId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex, Claude or Grok Build as the review guide model in Settings → Source control & issues.",
      });
    }
    if (selectedDisabled && selection.instanceId === requested.instanceId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
      });
    }
    return {
      kind: "provider",
      selection,
      provider: snapshots.find((provider) => provider.instanceId === selection.instanceId),
    } satisfies TextGenerationTarget;
  });
});

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const resolveTarget = yield* makeTargetResolver;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    selection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    const target = yield* resolveTarget(operation, selection, projectId ?? null);
    if (target.kind === "text-generator") {
      return yield* invoke(
        TextGenerationOperations.fromRunner("TextGenerator", target.runner),
        target.selection,
      );
    }
    return yield* installationGate.execute(
      target.selection.instanceId,
      resolveInstance(registry, operation, target.selection.instanceId).pipe(
        Effect.flatMap((service) => invoke(service, target.selection)),
      ),
    );
  });
  return TextGeneration.of({
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function* (input) {
      // The provider starts its own limit only once the installation gate lets the call in, so the
      // wait for a provider update needs one too.
      const admitted = yield* Deferred.make<void>();
      const admissionTimeout = Deferred.await(admitted).pipe(
        TextGenerationOperations.timeoutResponse({
          operation: "generateBranchName",
          responseTimeout: input.responseTimeout,
        }),
        Effect.andThen(Effect.never),
      );
      return yield* generate(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) =>
          Deferred.succeed(admitted, undefined).pipe(
            Effect.andThen(service.generateBranchName({ ...input, modelSelection })),
          ),
      ).pipe(Effect.raceFirst(admissionTimeout));
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateSharedContextProposals: Effect.fn("TextGeneration.generateSharedContextProposals")(
      function (input) {
        return generate(
          "generateSharedContextProposals",
          input.modelSelection,
          null,
          (service, modelSelection) =>
            service.generateSharedContextProposals({ ...input, modelSelection }),
        );
      },
    ),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
