import { expect, it, vi } from "vite-plus/test";
import { openMicrophone } from "./requestMicrophone";

function installMicrophoneFixture(
  getUserMedia: () => Promise<unknown>,
  restartAudioService: () => Promise<boolean>,
  platform = "linux",
) {
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("window", {
    desktopBridge: { getClientPlatform: () => platform, restartAudioService },
  });
  return { [Symbol.dispose]: () => vi.unstubAllGlobals() };
}

it("reopens the Linux desktop microphone after the audio utility restarts", async () => {
  const stream = { getTracks: () => [] };
  const open = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("Device disconnected", "NotReadableError"))
    .mockResolvedValueOnce(stream);
  const restart = vi.fn().mockResolvedValue(true);
  using _fixture = installMicrophoneFixture(open, restart);

  await expect(openMicrophone("")).resolves.toBe(stream);
  expect(open.mock.calls).toEqual([[{ audio: true }], [{ audio: true }]]);
  expect(restart).toHaveBeenCalledOnce();
});

it.each([
  ["linux", "NotAllowedError"],
  ["darwin", "NotReadableError"],
])("preserves %s %s without restarting the utility", async (platform, name) => {
  const error = new DOMException("Unavailable", name);
  const open = vi.fn().mockRejectedValue(error);
  const restart = vi.fn().mockResolvedValue(true);
  using _fixture = installMicrophoneFixture(open, restart, platform);

  await expect(openMicrophone("")).rejects.toBe(error);
  expect(open).toHaveBeenCalledOnce();
  expect(restart).not.toHaveBeenCalled();
});

it("keeps the system-default fallback when a chosen device is missing", async () => {
  const stream = { getTracks: () => [] };
  const open = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("Device disconnected", "NotFoundError"))
    .mockResolvedValueOnce(stream);
  const restart = vi.fn().mockResolvedValue(true);
  using _fixture = installMicrophoneFixture(open, restart);

  await expect(openMicrophone("external")).resolves.toBe(stream);
  expect(open.mock.calls).toEqual([
    [{ audio: { deviceId: { exact: "external" } } }],
    [{ audio: true }],
  ]);
  expect(restart).not.toHaveBeenCalled();
});

it("does not reopen a microphone after the request ends during recovery", async () => {
  const began = Promise.withResolvers<void>();
  const recovered = Promise.withResolvers<boolean>();
  const open = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("Device disconnected", "NotReadableError"));
  const restart = () => {
    began.resolve();
    return recovered.promise;
  };
  using _fixture = installMicrophoneFixture(open, restart);
  const abort = new AbortController();
  const request = openMicrophone("", abort.signal);
  await began.promise;
  abort.abort();
  recovered.resolve(true);
  await expect(request).rejects.toBe(abort.signal.reason);
  expect(open).toHaveBeenCalledOnce();
});
