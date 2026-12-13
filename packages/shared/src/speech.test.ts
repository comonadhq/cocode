import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, SPEECH_MAX_OPTIONS_BYTES } from "@cocode/contracts";

import {
  chooseSetupSpeechModel,
  recommendSpeechModels,
  decodeSpeechPcmRequest,
  encodeSpeechPcm16,
  encodeSpeechPcmRequest,
  resolveSpeechVocabulary,
} from "./speech.ts";

describe("speech PCM request framing", () => {
  it("round-trips options and unaligned PCM without changing audio bytes", () => {
    const pcm = new Uint8Array(new Float32Array([0.25, -0.5]).buffer);
    const options = { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "fr" };
    const body = encodeSpeechPcmRequest(pcm, options);
    const pool = new Uint8Array(body.length + 3);
    pool.set(body, 3);
    expect(decodeSpeechPcmRequest(pool.subarray(3))).toEqual({ pcm, options });
  });

  it("[control:sync-fix-52990] decodes signed samples from either byte alignment and rejects an incomplete sample", () => {
    const options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS;
    const s16le = new Uint8Array([0, 128, 0, 0, 0, 64, 255, 127]);
    const body = encodeSpeechPcmRequest({ s16le }, options);
    const header = new DataView(body.buffer).getUint32(0, true);
    expect(header).toBeGreaterThan(SPEECH_MAX_OPTIONS_BYTES);
    const shifted = new Uint8Array(body.byteLength + 1);
    shifted.set(body, 1);
    for (const frame of [body, shifted.subarray(1)]) {
      const { pcm } = decodeSpeechPcmRequest(frame);
      expect(pcm).toEqual(new Uint8Array(new Float32Array([-1, 0, 0.5, 32767 / 32768]).buffer));
    }
    expect(() => decodeSpeechPcmRequest(body.subarray(0, -1))).toThrow(
      "Invalid 16-bit PCM audio length.",
    );
  });

  it("rounds and clamps Float32 to the PCM16 the live stream sends", () => {
    const pcm16 = encodeSpeechPcm16(new Float32Array([0.5, -1, 2]));
    expect([...new Int16Array(pcm16.buffer)]).toEqual([16384, -32768, 32767]);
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
