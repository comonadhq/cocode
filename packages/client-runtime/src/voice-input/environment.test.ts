import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  EnvironmentId,
  type EnvironmentSpeechModel,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { BearerConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import {
  installEnvironmentSpeechModel,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
} from "./environment.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { decodeSpeechPcmRequest } from "@cocode/shared/speech";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.test",
  socketUrl: "wss://remote.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "token" },
  target: new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Remote environment",
    connectionId: "connection-1",
  }),
};

const model = (
  state: EnvironmentSpeechModel["state"],
  active: boolean,
): EnvironmentSpeechModel => ({
  id: "voxtral-mini",
  name: "Voxtral Mini",
  description: "",
  size: 1,
  languages: ["en"],
  accuracy: 1,
  speed: 1,
  recommended: false,
  supportsStreaming: false,
  supportsLanguageDetection: false,
  supportsTranslation: false,
  active,
  state,
});

describe("installEnvironmentSpeechModel", () => {
  it.effect.each([
    {
      name: "selects the model once its download finishes",
      downloaded: model("installed", false),
      selects: true,
    },
  ])("$name", ({ downloaded, selects }) =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const client = HttpClient.make((request) => {
        const path = new URL(request.url).pathname;
        paths.push(path);
        const answer = path.endsWith("/select") ? model("installed", true) : downloaded;
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ models: [answer] })),
        );
      });

      const { models } = yield* installEnvironmentSpeechModel(PREPARED, downloaded.id).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(paths).toEqual([
        "/api/voice/models/download",
        ...(selects ? ["/api/voice/models/select"] : []),
      ]);
      expect(models[0]?.active).toBe(selects || downloaded.active);
    }),
  );
});

it.effect.each([false, true])(
  "[control:sync-fix-52990-wire] negotiates the sample width again after a host change (cloud=%s)",
  (cloud) =>
    Effect.gen(function* () {
      const frames: Uint8Array[] = [];
      const client = layerRemoteHttpClient(async (input, init) => {
        frames.push(new Uint8Array(await new Request(input, init).arrayBuffer()));
        return Response.json({ text: "hello" });
      });
      const s16le = new Uint8Array([0, 128, 0, 64]);
      const options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS;
      for (const voicePcm16 of [true, false, undefined]) {
        const prepared: PreparedConnection =
          voicePcm16 === undefined
            ? PREPARED
            : {
                ...PREPARED,
                descriptor: {
                  environmentId: PREPARED.environmentId,
                  label: "Speech",
                  platform: { os: "linux", arch: "x64" },
                  serverVersion: "1.0.0",
                  capabilities: { repositoryIdentity: true, voicePcm16 },
                },
              };
        const send = cloud
          ? transcribeCloudPcm(prepared, "openai", { s16le }, options, () => true)
          : transcribeEnvironmentPcm(prepared, { s16le }, options, () => true);
        expect(yield* send.pipe(Effect.provide(client))).toEqual({ text: "hello" });
      }
      const floats = new Uint8Array(new Float32Array([-1, 0.5]).buffer);
      expect(
        frames.map((frame) => {
          const header = new DataView(frame.buffer, frame.byteOffset).getUint32(0, true);
          expect(decodeSpeechPcmRequest(frame)).toEqual({ pcm: floats, options });
          return frame.subarray(4 + (header & 0x7fff_ffff));
        }),
      ).toEqual([s16le, floats, floats]);
    }),
);
