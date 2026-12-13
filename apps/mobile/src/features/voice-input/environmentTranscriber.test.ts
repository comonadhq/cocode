import type { SpeechPcm16 } from "@cocode/shared/speech";
import { expect, it, vi } from "vite-plus/test";
import { createEnvironmentTranscriber } from "./environmentTranscriber";

it("never uploads a recording whose grant changed while the phone decoded it", async () => {
  let grant = 1;
  const decoding = Promise.withResolvers<void>();
  const decoded = Promise.withResolvers<Uint8Array>();
  const upload = vi.fn(async () => "hello");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => grant === 1,
    prepare: async () => "en",
    decode: () => {
      decoding.resolve();
      return decoded.promise;
    },
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const transcription = recording.transcribe("file:///draft.m4a", options);
  await decoding.promise;
  grant++;
  decoded.resolve(new Uint8Array([0, 128, 0, 64]));
  await expect(transcription).rejects.toMatchObject({ code: "cancelled" });
  expect(upload).not.toHaveBeenCalled();
});

it("[control:sync-fix-52990-mobile] sends the original signed samples only after the recording is finished", async () => {
  const upload = vi.fn(async (pcm: SpeechPcm16) => {
    expect(pcm.s16le).toEqual(new Uint8Array([0, 128, 0, 64]));
    return "hello";
  });
  const ready = Promise.withResolvers<string>();
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: () => ready.promise,
    decode: async () => new Uint8Array([255, 0, 128, 0, 64, 255]).subarray(1, 5),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const starting = recording.start?.("file:///draft.m4a", options);
  expect(upload).not.toHaveBeenCalled();
  ready.resolve("en");
  await starting;
  expect(recording.locale).toBe("en");
  expect(upload).not.toHaveBeenCalled();
  await expect(recording.transcribe("file:///draft.m4a", options)).resolves.toBe("hello");
});

it("keeps the final sample when decoding a recording past five minutes", async () => {
  const pcm = new Int16Array(16_000 * 300 + 1);
  pcm[pcm.length - 1] = 16384;
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => "en",
    decode: async () => new Uint8Array(pcm.buffer),
    upload: async ({ s16le }) => {
      expect(s16le.byteLength).toBe(pcm.byteLength);
      expect(new DataView(s16le.buffer, s16le.byteOffset).getInt16(s16le.length - 2, true)).toBe(
        16384,
      );
      return "last word";
    },
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await expect(recording.transcribe("file:///draft.m4a", options)).resolves.toBe("last word");
});
