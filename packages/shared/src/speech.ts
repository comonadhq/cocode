import {
  CLOUD_SPEECH_PROVIDER_NAMES,
  type CloudSpeechProvider,
  type EnvironmentSpeechModel,
  type SpeechBenchmarkTier,
  SPEECH_MAX_OPTIONS_BYTES,
  type SpeechCustomWords,
  SpeechTranscriptionOptions,
} from "@cocode/contracts";
import * as Schema from "effect/Schema";
import recommendationPolicy from "./speechRecommendationPolicy.json" with { type: "json" };

const decodeOptions = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechTranscriptionOptions));
const encodeOptions = Schema.encodeSync(Schema.fromJsonString(SpeechTranscriptionOptions));

export type SpeechRecommendationRole = "recommended" | "faster" | "accurate";
type RecommendationModel = Pick<EnvironmentSpeechModel, "id" | "languages" | "benchmark">;

export function recommendSpeechModels(
  models: readonly RecommendationModel[],
  languages: readonly string[],
  tier: SpeechBenchmarkTier | undefined,
) {
  const wanted = [...new Set(languages)];
  const roles = new Map<string, SpeechRecommendationRole>();
  if (wanted.length === 0 || tier === undefined) return roles;
  const policy = recommendationPolicy;
  const scored = models.flatMap((model) => {
    if (!wanted.every((language) => model.languages.includes(language))) return [];
    const errors = wanted.flatMap((language) => {
      const error = model.benchmark?.accuracy[language]?.errorPercent;
      return error !== undefined && Number.isFinite(error) && error >= 0 ? [error] : [];
    });
    const wait = model.benchmark?.secondsPer30s[tier];
    if (wait == null || !Number.isFinite(wait) || wait < 0 || errors.length !== wanted.length)
      return [];
    const error = Math.exp(errors.reduce((sum, value) => sum + Math.log(value), 0) / errors.length);
    return [
      {
        id: model.id,
        error,
        worst: Math.max(...errors),
        wait,
        cost: error + policy.waitWeight * Math.max(0, wait - policy.freeWaitSeconds),
      },
    ];
  });

  const useful = scored.filter((model) => model.worst < policy.maxLanguageErrorPercent);
  const pool = useful.length > 0 ? useful : scored;
  type Score = (typeof scored)[number];
  const lowest = (candidates: readonly Score[], score: (model: Score) => number) =>
    candidates.reduce<Score | undefined>(
      (best, model) => (best === undefined || score(model) < score(best) ? model : best),
      undefined,
    );
  const withinBudget = pool.filter((model) => model.wait <= policy.overallMaxWaitSeconds);
  const best =
    useful.length > 0
      ? lowest(withinBudget.length > 0 ? withinBudget : pool, (model) => model.cost)
      : lowest(pool, (model) => model.worst + model.error / 1_000);
  if (!best) return roles;
  roles.set(best.id, "recommended");
  if (useful.length === 0) return roles;

  const quicker = pool.filter((model) => model.wait < best.wait);
  const faster =
    lowest(
      quicker.filter((model) => model.wait <= policy.fastMaxWaitSeconds),
      (model) => model.error,
    ) ?? lowest(quicker, (model) => model.wait + model.error / 1_000);
  if (faster) roles.set(faster.id, "faster");
  const accurate = lowest(
    pool.filter((model) => model.error < best.error && model.wait <= policy.accurateMaxWaitSeconds),
    (model) => model.error,
  );
  if (accurate && !roles.has(accurate.id)) roles.set(accurate.id, "accurate");
  return roles;
}

export function cloudSpeechDisclosure(provider: CloudSpeechProvider, environment: string) {
  return provider === "openrouter"
    ? `After you stop, ${environment} sends the recording to OpenRouter. OpenRouter chooses who runs your model. CoCode requests zero data retention; your OpenRouter account may allow safety retention.`
    : `After you stop, ${environment} sends your recording and vocabulary hints, including project names, to ${CLOUD_SPEECH_PROVIDER_NAMES[provider]}.`;
}

// Only offer explicit hints understood by all cloud APIs; other languages can still be detected.
export const cloudSpeechLanguages = {
  supportsLanguageDetection: true,
  languages:
    "ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh".split(
      " ",
    ),
};

/** Resolve the language the model can produce from the requested language. */
export function effectiveSpeechLanguage(
  model: { readonly languages: readonly string[]; readonly supportsLanguageDetection: boolean },
  intent: string,
): string {
  if (model.languages.length === 1) return model.languages[0]!;
  if (intent !== "auto" && model.languages.includes(intent)) return intent;
  if (model.supportsLanguageDetection) return "auto";
  return model.languages.find((language) => language === "en") ?? model.languages[0] ?? "auto";
}

/** The final byte count can arrive before the download finishes writing to disk. */
export function speechModelDownloadPercent(downloaded: number, size: number) {
  return Math.min(99, Math.floor((downloaded * 100) / size));
}

/**
 * Offer the selected or benchmarked model that can transcribe the preferred language.
 * Without a language hint, offer the selected model if it is still available.
 */
export function chooseSetupSpeechModel<
  Model extends RecommendationModel & {
    readonly supportsLanguageDetection: boolean;
    readonly recommended: boolean;
  },
>(
  models: readonly Model[],
  input: {
    readonly selectedModelId: string;
    readonly intent: string;
    readonly preferred: readonly string[];
    readonly benchmarkTier?: SpeechBenchmarkTier | undefined;
  },
) {
  if (input.intent === "auto" && input.preferred.length === 0) {
    const model = models.find(({ id }) => id === input.selectedModelId);
    return model && { model, language: null, recommended: false };
  }
  for (const language of input.intent === "auto" ? input.preferred : [input.intent]) {
    const capable = models.filter((model) => {
      const effective = effectiveSpeechLanguage(model, input.intent);
      return effective === language || (effective === "auto" && model.languages.includes(language));
    });
    const preferred = recommendSpeechModels(capable, [language], input.benchmarkTier)
      .keys()
      .next().value;
    const model =
      capable.find(({ id }) => id === input.selectedModelId) ??
      capable.find(({ id }) => id === preferred) ??
      capable.find(({ recommended }) => recommended) ??
      capable[0];
    if (model) return { model, language, recommended: model.id === preferred };
  }
  return undefined;
}

const vocabularyKey = (value: string) => value.trim().normalize("NFC").toLocaleLowerCase();

/**
 * Project spellings win over personal ones. Hint terms, such as the project name or the
 * correction cue, only steer recognition, so they travel apart from the dictionary.
 */
export function resolveSpeechVocabulary(input: {
  readonly personal: SpeechCustomWords;
  readonly project: SpeechCustomWords;
  readonly hints?: ReadonlyArray<string>;
}): { readonly speechCustomWords: SpeechCustomWords; readonly speechHints: string[] } {
  const seen = new Set<string>();
  const speechCustomWords = [...input.project, ...input.personal]
    .flatMap(({ term, aliases }) => {
      if (seen.has(vocabularyKey(term))) return [];
      seen.add(vocabularyKey(term));
      const uniqueAliases = aliases.filter((alias) => {
        if (seen.has(vocabularyKey(alias))) return false;
        seen.add(vocabularyKey(alias));
        return true;
      });
      return [{ term, aliases: uniqueAliases }];
    })
    .slice(0, 100);
  const known = new Set(
    speechCustomWords.flatMap(({ term, aliases }) => [term, ...aliases].map(vocabularyKey)),
  );
  // A hint that is already a dictionary entry keeps that entry and its aliases in place.
  const speechHints = (input.hints ?? []).flatMap((hint) => {
    const term = hint.replace(/\s+/g, " ").trim();
    if (term.length === 0 || term.length > 50 || known.has(vocabularyKey(term))) return [];
    known.add(vocabularyKey(term));
    return [term];
  });
  return { speechCustomWords, speechHints };
}

export function encodeSpeechPcm16(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(pcm.length);
  for (const [index, value] of pcm.entries()) {
    const sample = Math.max(-1, Math.min(1, value));
    samples[index] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return new Uint8Array(samples.buffer);
}

export function speechPcm16ToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  if (bytes.byteLength % 2 !== 0) throw new Error("Invalid 16-bit PCM audio length.");
  const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pcm = new Float32Array(bytes.byteLength / 2);
  for (let index = 0; index < pcm.length; index++)
    pcm[index] = samples.getInt16(index * 2, true) / 32768;
  return pcm;
}

export type SpeechPcm16 = { readonly s16le: Uint8Array };
export type SpeechPcm = Uint8Array | SpeechPcm16;

const PCM16_FLAG = 0x8000_0000;

export function encodeSpeechPcmRequest(
  pcm: SpeechPcm,
  options: SpeechTranscriptionOptions,
): Uint8Array<ArrayBuffer> {
  const metadata = new TextEncoder().encode(encodeOptions(options));
  if (metadata.byteLength > SPEECH_MAX_OPTIONS_BYTES)
    throw new Error("Speech options are too large.");
  const signed = "s16le" in pcm;
  const audio = signed ? pcm.s16le : pcm;
  const body = new Uint8Array(4 + metadata.byteLength + audio.byteLength);
  new DataView(body.buffer).setUint32(0, metadata.byteLength + (signed ? PCM16_FLAG : 0), true);
  body.set(metadata, 4);
  body.set(audio, 4 + metadata.byteLength);
  return body;
}

export function decodeSpeechPcmRequest(body: Uint8Array) {
  if (body.byteLength < 4) throw new Error("Missing speech options.");
  const header = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true);
  const signed = header >= PCM16_FLAG;
  const length = signed ? header - PCM16_FLAG : header;
  if (length > SPEECH_MAX_OPTIONS_BYTES || 4 + length >= body.byteLength)
    throw new Error("Invalid speech options length.");
  const options = decodeOptions(
    new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(4, 4 + length)),
  );
  const audio = body.subarray(4 + length);
  return { pcm: signed ? new Uint8Array(speechPcm16ToFloat32(audio).buffer) : audio, options };
}
