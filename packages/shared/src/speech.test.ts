import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SPEECH_MAX_OPTIONS_BYTES,
  SpeechTranscriptionOptions,
} from "@cocode/contracts";
import { Schema } from "effect";

import {
  chooseSetupSpeechModel,
  recommendSpeechModels,
  decodeSpeechPcmRequest,
  encodeSpeechPcmRequest,
  resolveSpeechVocabulary,
  speechModelDownloadPercent,
} from "./speech.ts";

const isSpeechTranscriptionOptions = Schema.is(SpeechTranscriptionOptions);

describe("speechModelDownloadPercent", () => {
  it.each([
    { downloaded: 995, percent: 99 },
    { downloaded: 1_000, percent: 99 },
  ])("reads $downloaded of 1000 bytes as $percent", ({ downloaded, percent }) => {
    expect(speechModelDownloadPercent(downloaded, 1_000)).toBe(percent);
  });
});

describe("speech PCM request framing", () => {
  it("round-trips options and unaligned PCM without changing audio bytes", () => {
    const pcm = new Uint8Array(new Float32Array([0.25, -0.5]).buffer);
    const options = { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "fr" };
    const body = encodeSpeechPcmRequest(pcm, options);
    const pool = new Uint8Array(body.length + 3);
    pool.set(body, 3);
    expect(decodeSpeechPcmRequest(pool.subarray(3))).toEqual({ pcm, options });
  });

  it("accepts recordings from clients that predate silence filtering", () => {
    const metadata = new TextEncoder().encode(
      JSON.stringify({
        speechLanguage: "fr",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
      }),
    );
    const body = new Uint8Array(4 + metadata.length + 4);
    new DataView(body.buffer).setUint32(0, metadata.length, true);
    body.set(metadata, 4);
    expect(decodeSpeechPcmRequest(body).options).toEqual({
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: "fr",
      speechRemoveFillerWords: false,
      speechSilenceFiltering: true,
    });
  });

  it("round-trips a full JSON-escaped dictionary within the schema limits", () => {
    const spelling = (n: number) => "\u0000".repeat(47) + String(n).padStart(3, "0");
    const personal = Array.from({ length: 100 }, (_, i) => ({
      term: spelling(9 * i),
      aliases: Array.from({ length: 8 }, (_, a) => spelling(9 * i + a + 1)),
    }));
    const options: SpeechTranscriptionOptions = {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: spelling(0).slice(0, 16),
      ...resolveSpeechVocabulary({ personal, project: [] }),
      speechHints: Array.from({ length: 8 }, (_, i) => spelling(900 + i)),
      speechCorrectionWord: spelling(908),
    };
    expect(isSpeechTranscriptionOptions(options)).toBe(true);
    const pcm = Uint8Array.of(0, 0);
    const body = encodeSpeechPcmRequest(pcm, options);
    expect(decodeSpeechPcmRequest(body)).toEqual({ pcm, options });
    const startFrame = JSON.stringify({ type: "start", options });
    expect(new TextEncoder().encode(startFrame).byteLength).toBeLessThanOrEqual(
      SPEECH_MAX_OPTIONS_BYTES,
    );
  });

  it("rejects truncated frames, oversized option lengths and missing audio", () => {
    expect(() => decodeSpeechPcmRequest(new Uint8Array(3))).toThrow();
    const oversized = new Uint8Array(5);
    new DataView(oversized.buffer).setUint32(0, SPEECH_MAX_OPTIONS_BYTES + 1, true);
    expect(() => decodeSpeechPcmRequest(oversized)).toThrow();
    expect(() =>
      decodeSpeechPcmRequest(
        encodeSpeechPcmRequest(new Uint8Array(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS),
      ),
    ).toThrow();
  });
});

describe("resolveSpeechVocabulary", () => {
  it("prefers project spellings and keeps hints out of the dictionary", () => {
    const personal = Array.from({ length: 100 }, (_, index) => ({
      term: `word${index}`,
      aliases: index === 0 ? ["Effect"] : [],
    }));
    const resolved = resolveSpeechVocabulary({
      personal,
      project: [{ term: "effect", aliases: ["a fact"] }],
      hints: ["  Project   Vocabulary ", "word1", "", "x".repeat(51), "project vocabulary"],
    });
    expect(resolved.speechHints).toEqual(["Project Vocabulary"]);
    expect(resolved.speechCustomWords).toHaveLength(100);
    expect(resolved.speechCustomWords.slice(0, 2)).toEqual([
      { term: "effect", aliases: ["a fact"] },
      { term: "word0", aliases: [] },
    ]);
    expect(resolved.speechCustomWords.at(-1)?.term).toBe("word98");
  });
});

it("recommends measured options for all selected languages at the effective tier", () => {
  const benchmark = (id: string, errorPercent: number, wait: number, languages = ["en", "de"]) => ({
    id,
    languages,
    benchmark: {
      accuracy: Object.fromEntries(
        languages.map((language) => [language, { grade: "A" as const, errorPercent }]),
      ),
      secondsPer30s: { accelerated: wait },
    },
  });
  const models = [
    benchmark("balanced", 6, 4),
    benchmark("fast", 8, 1),
    benchmark("accurate", 5, 8),
    benchmark("one-language", 1, 1, ["en"]),
  ];
  expect([...recommendSpeechModels(models, ["en", "de"], "accelerated")]).toEqual([
    ["balanced", "recommended"],
    ["fast", "faster"],
    ["accurate", "accurate"],
  ]);
  expect([...recommendSpeechModels(models, ["en", "de"], "cpu")]).toEqual([]);
  expect([...recommendSpeechModels(models, [], "accelerated")]).toEqual([]);
});

describe("chooseSetupSpeechModel", () => {
  const model = (
    id: string,
    languages: string[],
    supportsLanguageDetection: boolean,
    recommended: boolean,
  ) => ({ id, languages, supportsLanguageDetection, recommended });
  const catalog = [
    model("unrecommended", ["en", "de", "es"], true, false),
    model("english", ["en"], false, true),
    model("fixed", ["en", "de"], false, true),
    model("detecting", ["en", "de", "fr"], true, true),
  ];

  it("uses the current environment's benchmark tier for an unselected model", () => {
    const portable = {
      ...model("portable", ["de"], false, false),
      benchmark: {
        accuracy: { de: { grade: "B" as const, errorPercent: 7 } },
        secondsPer30s: { cpu: 1, accelerated: 2 },
      },
    };
    const accelerated = {
      ...model("accelerated", ["de"], false, true),
      benchmark: {
        accuracy: { de: { grade: "A" as const, errorPercent: 4 } },
        secondsPer30s: { cpu: 9, accelerated: 1 },
      },
    };
    const choice = {
      selectedModelId: "unavailable",
      intent: "de",
      preferred: [] as const,
    };
    const candidates = [accelerated, portable];
    expect(chooseSetupSpeechModel(candidates, { ...choice, benchmarkTier: "cpu" })?.model.id).toBe(
      "portable",
    );
    expect(
      chooseSetupSpeechModel(candidates, { ...choice, benchmarkTier: "accelerated" })?.model.id,
    ).toBe("accelerated");
  });

  it.each([
    [
      "keeps the selected English model for an English speaker",
      "english",
      "auto",
      ["en"],
      { id: "english", language: "en" },
    ],
    [
      "skips models that would transcribe English instead of German",
      "english",
      "auto",
      ["de", "en"],
      { id: "detecting", language: "de" },
    ],
    [
      "accepts a model without detection for a chosen language",
      "english",
      "de",
      ["en"],
      { id: "fixed", language: "de" },
    ],
    [
      "keeps a selected model that transcribes the language",
      "unrecommended",
      "auto",
      ["de"],
      { id: "unrecommended", language: "de" },
    ],
    [
      "moves on to the next preferred language a model transcribes",
      "english",
      "auto",
      ["ja", "fr"],
      { id: "detecting", language: "fr" },
    ],
    [
      "falls back to a model that is not recommended",
      "english",
      "auto",
      ["es"],
      { id: "unrecommended", language: "es" },
    ],
    ["offers nothing when no model transcribes the language", "english", "auto", ["ja"], undefined],
    [
      "offers the selected model without a language recommendation when Auto has no preferences",
      "fixed",
      "auto",
      [],
      { id: "fixed", language: null },
    ],
    [
      "does not guess another model when Auto has no preferences or selection",
      "gone",
      "auto",
      [],
      undefined,
    ],
  ] as const)("%s", (_, selectedModelId, intent, preferred, expected) => {
    const choice = chooseSetupSpeechModel(catalog, { selectedModelId, intent, preferred });
    expect(choice && { id: choice.model.id, language: choice.language }).toEqual(expected);
  });
});
